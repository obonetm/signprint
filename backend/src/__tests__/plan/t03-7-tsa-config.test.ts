import '../test-db';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { removeTestDb } from '../test-db';
import { api, deviceTokenOf, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { runAsSystem, runAsTenant } from '../../lib/tenant-context';
import appPrisma from '../../lib/prisma';
import { DEFAULT_TENANT_SLUG } from '../../constants';
import {
  engineTsaConfig, invalidateTsaConfigCache, parseRootPem, TSA_CONFIG_CACHE_MS, TSA_SETTING_KEY,
} from '../../services/installation-tsa.service';
import { addLateTimestamps } from '../../services/archive-renewal.service';
import { TSA_NOT_CONFIGURED_MARK } from '../../services/tsa.service';
import { DEFAULT_TEST_PKI_DIR } from '../test-pki';
import { AppError } from '../../errors';
import { findPublicVerification } from '../../services/verification.service';

/**
 * T-03.7 (ADR-0017): TSA de la instalación configurada por SuperAdmin (credenciales cifradas, raíces confirmadas,
 * «Probar conexión»), enviada al motor en cada sellado, y sello de tiempo posterior de los documentos sellados sin TSA.
 * El motor se simula con un espía de fetch: estos tests no salen a ninguna TSA.
 */

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ELEMENTS = [{ tipo: 'firma', valor: PNG, x: 10, y: 10, width: 100, height: 40, pagina: 1 }];
const ROOT_PEM = fs.readFileSync(path.join(DEFAULT_TEST_PKI_DIR, 'certs', 'root-ca.pem'), 'utf8');
const TSA_PEM = fs.readFileSync(path.join(DEFAULT_TEST_PKI_DIR, 'certs', 'tsa.pem'), 'utf8');
const SECRET = 'contraseña-de-la-tsa-1';

describe('T-03.7 · TSA configurable desde la pantalla (ADR-0017)', () => {
  let saToken: string;
  let fetchSpy: jest.SpyInstance | undefined;
  const created: string[] = [];
  const sa = <T extends { set: (k: string, v: string) => T }>(r: T) => r.set('Authorization', `Bearer ${saToken}`);

  beforeAll(async () => {
    const admin = await prisma.superAdmin.create({ data: { username: `sa-t037-${Date.now()}`, name: 'SA T037', password: await bcrypt.hash('clave-del-superadmin', 4) } });
    saToken = (await api().post('/api/superadmin/login').send({ username: admin.username, password: 'clave-del-superadmin' })).body.token;
    expect(saToken).toBeTruthy();
    // La auditoría global (TSA_CONFIG_CHANGED, TSA_CONNECTION_TESTED) va al departamento por defecto
    if (!(await prisma.tenant.findUnique({ where: { slug: DEFAULT_TENANT_SLUG } }))) await makeTenant({ slug: DEFAULT_TENANT_SLUG });
  });
  beforeEach(async () => {
    await prisma.installationSetting.deleteMany({});
    invalidateTsaConfigCache();
  });
  afterEach(() => { fetchSpy?.mockRestore(); fetchSpy = undefined; });
  afterAll(async () => {
    for (const dir of created) fs.rmSync(dir, { recursive: true, force: true });
    await prisma.$disconnect(); removeTestDb();
  });

  const basicTsa = (extra: Record<string, unknown> = {}) => ({ url: 'https://tsa.example/tsr', auth: 'basic', username: 'hospital', password: SECRET, ...extra });
  const save = (tsas: unknown[], version: number) => sa(api().put('/api/superadmin/tsa')).send({ tsas, version });

  describe('pantalla de SuperAdmin', () => {
    it('solo SuperAdmin: sin su token, 401', async () => {
      expect((await api().get('/api/superadmin/tsa')).status).toBe(401);
      expect((await api().put('/api/superadmin/tsa').send({ tsas: [], version: 0 })).status).toBe(401);
    });

    it('guarda la TSA con la contraseña cifrada; la API nunca la devuelve y la auditoría no lleva URL ni secretos', async () => {
      const empty = await sa(api().get('/api/superadmin/tsa'));
      expect(empty.body).toMatchObject({ tsas: [], roots: [], version: 0 });

      const res = await save([basicTsa()], 0);
      expect(res.status).toBe(200);
      expect(res.body.version).toBe(1);
      expect(res.body.tsas).toEqual([expect.objectContaining({ url: 'https://tsa.example/tsr', auth: 'basic', username: 'hospital', passwordSet: true, headerValueSet: false, clientCertSet: false })]);
      expect(JSON.stringify(res.body)).not.toContain(SECRET);

      const row = await prisma.installationSetting.findUniqueOrThrow({ where: { key: TSA_SETTING_KEY } });
      expect(row.value).not.toContain(SECRET);
      expect(row.value).toMatch(/"password":"v2[.:]/);

      const audit = await prisma.auditLog.findFirst({ where: { eventType: 'TSA_CONFIG_CHANGED' }, orderBy: { timestamp: 'desc' } });
      expect(audit?.description).toContain('0 → 1');
      expect(audit?.description).not.toContain('tsa.example');
      expect(audit?.description).not.toContain(SECRET);
    });

    it('al editar sin volver a escribir la contraseña se conserva; al cambiar de autenticación se descarta', async () => {
      const first = await save([basicTsa()], 0);
      const id = first.body.tsas[0].id as string;
      const kept = await save([{ id, url: 'https://tsa.example/tsr', auth: 'basic', username: 'otro' }], 1);
      expect(kept.status).toBe(200);
      expect(kept.body.tsas[0]).toMatchObject({ id, username: 'otro', passwordSet: true });
      expect(JSON.parse((await engineTsaConfig())!).tsas[0]).toMatchObject({ username: 'otro', password: SECRET });

      const switched = await save([{ id, url: 'https://tsa.example/tsr', auth: 'header', headerName: 'X-Api-Key', headerValue: 'token-1' }], 2);
      expect(switched.status).toBe(200);
      expect(switched.body.tsas[0]).toMatchObject({ auth: 'header', passwordSet: false, headerValueSet: true, username: null });
      const engine = JSON.parse((await engineTsaConfig())!).tsas[0];
      expect(engine).toEqual({ url: 'https://tsa.example/tsr', auth: 'header', headerName: 'X-Api-Key', headerValue: 'token-1' });
    });

    it.each([
      [{ url: 'http://tsa.example/tsr', auth: 'none' }, 'https://'],
      [{ url: 'https://tsa.example/tsr', auth: 'basic', username: 'u' }, 'usuario y contraseña'],
      [{ url: 'https://tsa.example/tsr', auth: 'header', headerName: 'Host', headerValue: 'x' }, 'cabecera'],
      [{ url: 'https://tsa.example/tsr', auth: 'client_cert' }, '.p12'],
      [{ url: 'https://tsa.example/tsr', auth: 'kerberos' }, 'auth'],
    ])('rechaza una TSA incompleta o no válida (%j)', async (tsa, message) => {
      const res = await save([tsa], 0);
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain(message);
    });

    it('rechaza dos TSA con la misma URL y más de 5', async () => {
      expect((await save([basicTsa(), basicTsa()], 0)).status).toBe(400);
      const many = Array.from({ length: 6 }, (_, i) => ({ url: `https://tsa${i}.example/tsr`, auth: 'none' }));
      expect((await save(many, 0)).status).toBe(400);
    });

    it('control de concurrencia: con una versión antigua, 409', async () => {
      expect((await save([basicTsa()], 0)).status).toBe(200);
      expect((await save([{ url: 'https://otra.example/tsr', auth: 'none' }], 0)).status).toBe(409);
    });

    it('el certificado de cliente se guarda cifrado y llega al motor en Base64 sin espacios', async () => {
      const p12 = crypto.randomBytes(64).toString('base64');
      const res = await save([{ url: 'https://tsa.example/tsr', auth: 'client_cert', clientCertP12: `${p12.slice(0, 10)}\n${p12.slice(10)}`, clientCertPassword: 'p' }], 0);
      expect(res.status).toBe(200);
      expect(res.body.tsas[0]).toMatchObject({ clientCertSet: true });
      expect((await prisma.installationSetting.findUniqueOrThrow({ where: { key: TSA_SETTING_KEY } })).value).not.toContain(p12.slice(10, 40));
      expect(JSON.parse((await engineTsaConfig())!).tsas[0]).toMatchObject({ clientCertP12: p12, clientCertPassword: 'p' });
    });

    it('raíces: se confirma un PEM de CA, se rechaza uno que no es de CA, y se retira', async () => {
      const added = await sa(api().post('/api/superadmin/tsa/roots')).send({ pem: ROOT_PEM, version: 0 });
      expect(added.status).toBe(200);
      const root = parseRootPem(ROOT_PEM);
      expect(added.body.roots).toEqual([{ sha256: root.sha256, subject: root.subject, notAfter: root.notAfter }]);
      expect(JSON.parse((await engineTsaConfig())!)).toEqual({ tsas: [], trustRootsPem: [root.pem] });

      const notCa = await sa(api().post('/api/superadmin/tsa/roots')).send({ pem: TSA_PEM, version: 1 });
      expect(notCa.status).toBe(400);
      expect(notCa.body.error ?? notCa.body.message).toMatch(/autoridad de certificación/);

      const removed = await sa(api().delete(`/api/superadmin/tsa/roots/${root.sha256}?version=1`));
      expect(removed.status).toBe(200);
      expect(removed.body.roots).toEqual([]);
      expect(await engineTsaConfig()).toBeNull();
    });

    it('«Probar conexión» usa la contraseña guardada si no se vuelve a escribir, envía las raíces y lo audita', async () => {
      const first = await save([basicTsa()], 0);
      await sa(api().post('/api/superadmin/tsa/roots')).send({ pem: ROOT_PEM, version: 1 });
      const root = parseRootPem(ROOT_PEM);
      let sent: Record<string, unknown> | undefined;
      fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        expect(String(url)).toMatch(/\/api\/tsa\/test$/);
        sent = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ ok: true, url: 'https://tsa.example/tsr', genTime: '2026-11-30T10:00:00+00:00', trusted: true,
          tsaCertificate: { subject: 'TSA' }, chain: [{ sha256: root.sha256 }], root: { sha256: root.sha256, pem: root.pem } }), { status: 200 });
      });
      const res = await sa(api().post('/api/superadmin/tsa/test')).send({ id: first.body.tsas[0].id, url: 'https://tsa.example/tsr', auth: 'basic', username: 'hospital' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: true, trusted: true, rootConfirmed: true });
      expect(sent).toEqual({ tsa: { url: 'https://tsa.example/tsr', auth: 'basic', username: 'hospital', password: SECRET }, trustRootsPem: [root.pem] });
      const audit = await prisma.auditLog.findFirst({ where: { eventType: 'TSA_CONNECTION_TESTED' }, orderBy: { timestamp: 'desc' } });
      expect(audit?.description).toContain(root.sha256.slice(0, 16));
      expect(audit?.description).not.toContain(SECRET);
    });

    it('«Probar conexión» con fallo del motor: el motivo llega a la pantalla', async () => {
      fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({ ok: false, url: 'https://tsa.example/tsr', error: 'La TSA rechazó las credenciales (HTTP 401).' }), { status: 200 }));
      const res = await sa(api().post('/api/superadmin/tsa/test')).send(basicTsa());
      expect(res.body).toEqual({ ok: false, url: 'https://tsa.example/tsr', error: 'La TSA rechazó las credenciales (HTTP 401).' });
    });
  });

  describe('lectura y caché', () => {
    it('app_user (contexto de un departamento) no ve la configuración de la instalación (RLS)', async () => {
      await save([basicTsa()], 0);
      const { tenant } = await makeTenant();
      // Cliente de la aplicación (clinicsign_app con RLS), no el administrador de los tests
      const rows = await runAsTenant(tenant.id, () => appPrisma.installationSetting.findMany());
      expect(rows).toEqual([]);
      expect(await runAsSystem('test', () => appPrisma.installationSetting.count())).toBe(1);
    });

    it('la configuración para el motor se cachea 30 s y se invalida al guardar', async () => {
      await save([basicTsa()], 0);
      const now = Date.now();
      const first = await engineTsaConfig(now);
      await prisma.installationSetting.deleteMany({}); // cambio por fuera: la caché aún no lo ve
      expect(await engineTsaConfig(now + TSA_CONFIG_CACHE_MS - 1)).toBe(first);
      expect(await engineTsaConfig(now + TSA_CONFIG_CACHE_MS + 1)).toBeNull();
    });

    it('credenciales que no se pueden descifrar: error claro, sin secretos', async () => {
      await save([basicTsa()], 0);
      const row = await prisma.installationSetting.findUniqueOrThrow({ where: { key: TSA_SETTING_KEY } });
      const stored = JSON.parse(row.value);
      stored.tsas[0].secrets.password = 'v2:dañado';
      await prisma.installationSetting.update({ where: { key: TSA_SETTING_KEY }, data: { value: JSON.stringify(stored) } });
      invalidateTsaConfigCache();
      await expect(engineTsaConfig()).rejects.toThrow(AppError);
      await expect(engineTsaConfig()).rejects.toThrow(/no se pueden descifrar/);
    });
  });

  describe('sellado', () => {
    let t: Awaited<ReturnType<typeof makeTenant>>;
    let nurse: string;
    beforeAll(async () => {
      t = await makeTenant();
      created.push(path.join(process.cwd(), 'uploads', t.tenant.id));
      await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-T037', pin: '1357' });
      nurse = await sessionFor(t.tenant, t.password, 'ENF-T037', '1357');
    });

    async function signWith(timestampStatus: string) {
      const rel = `${t.tenant.id}/pending/t037-${crypto.randomUUID()}.pdf`;
      const full = path.join(process.cwd(), 'uploads', rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, MINIMAL_PDF);
      const doc = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'x.pdf', pdfFilePath: rel } });
      const auth = (r: ReturnType<ReturnType<typeof api>['post']>) => r.set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', deviceTokenOf(nurse));
      const claim = await auth(api().post(`/api/documents/${doc.id}/claim`)).send({ tabletId: 'TAB-T037' });
      expect(claim.status).toBe(200);
      // Guardar la TSA lanza en segundo plano el sello posterior (renew-archive-timestamp), que puede coincidir con
      // esta firma: cada llamada recibe su propia respuesta (un cuerpo solo se lee una vez) y el formulario se toma
      // de la llamada de sellado (flatten), no de la primera que llegue.
      fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (url) => (String(url).endsWith('/api/pdf/flatten')
        ? new Response(Buffer.from('%PDF-1.7 /ByteRange firmado'), {
          status: 200, headers: { 'Content-Type': 'application/pdf', 'X-Timestamp-Status': timestampStatus, 'X-Pades-Level': timestampStatus === 'stamped' ? 'B-LT' : 'B-B' },
        })
        : new Response('sin TSA', { status: 409 })));
      const signed = await auth(api().post(`/api/documents/${doc.id}/sign`)).send({ elements: ELEMENTS, version: claim.body.document.version });
      expect(signed.status).toBe(200);
      const sealCall = fetchSpy.mock.calls.find(([url]) => String(url).endsWith('/api/pdf/flatten'));
      expect(sealCall).toBeDefined();
      const form = (sealCall![1] as RequestInit).body as FormData;
      fetchSpy.mockRestore(); fetchSpy = undefined;
      return { doc: await prisma.document.findUniqueOrThrow({ where: { id: doc.id } }), form };
    }

    it('cada sellado lleva la TSA de la pantalla (tsa_config) y, sin ella, no la lleva', async () => {
      const without = await signWith('disabled');
      expect(without.form.get('tsa_config')).toBeNull();

      await save([basicTsa()], 0);
      const withTsa = await signWith('stamped');
      expect(JSON.parse(String(withTsa.form.get('tsa_config')))).toEqual({ tsas: [{ url: 'https://tsa.example/tsr', auth: 'basic', username: 'hospital', password: SECRET }], trustRootsPem: [] });
      expect(withTsa.doc.lateTimestampPending).toBe(false);
    });

    it('sin TSA configurada: se sella, queda marcado para el sello posterior y DOCUMENT_SIGNED lo dice', async () => {
      const { doc } = await signWith('disabled');
      expect(doc.status).toBe('COMPLETED');
      expect(doc.lateTimestampPending).toBe(true);
      const signedLog = await prisma.auditLog.findFirst({ where: { documentId: doc.id, eventType: 'DOCUMENT_SIGNED' } });
      expect(signedLog?.description).toContain(TSA_NOT_CONFIGURED_MARK);
    });

    it('sello posterior: con TSA, el documento recibe su sello, conserva la versión anterior y se audita', async () => {
      const { doc } = await signWith('disabled');
      const file = path.join(process.cwd(), 'uploads', doc.signedPdfPath!);
      const before = fs.readFileSync(file);

      // Sin TSA (el motor responde 409): sigue pendiente, sin error
      fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('sin TSA', { status: 409 }));
      await addLateTimestamps();
      expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).lateTimestampPending).toBe(true);
      fetchSpy.mockRestore();

      let sentConfig: string | null = null;
      fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        expect(String(url)).toMatch(/renew-archive-timestamp$/);
        const form = init?.body as FormData;
        sentConfig = form.get('tsa_config') as string | null;
        const input = Buffer.from(await (form.get('file') as Blob).arrayBuffer());
        return new Response(Buffer.concat([input, Buffer.from('\n% sello posterior\n%%EOF\n')]), { status: 200, headers: { 'X-Pades-Level': 'B-LTA', 'X-Archive-Expires': '2031-01-01T00:00:00+00:00' } });
      });
      // Guardar la TSA lanza enseguida una pasada; la del cron espera a que termine (no se solapan)
      await save([basicTsa()], 0);
      await addLateTimestamps();
      expect(sentConfig).toContain('tsa.example');

      const after = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
      expect(after.lateTimestampPending).toBe(false);
      expect(after.lateTimestampAt).toBeInstanceOf(Date);
      expect(after.padesLevel).toBe('B-LTA');
      expect(fs.readFileSync(file).subarray(0, before.length).equals(before)).toBe(true);
      const log = await prisma.auditLog.findFirst({ where: { documentId: doc.id, eventType: 'LATE_TIMESTAMP_ADDED' } });
      expect(log?.description).toContain('no la hora de la firma');
      // La verificación pública lo muestra
      const publicView = await findPublicVerification(after.verificationCode!);
      expect(publicView?.lateTimestampAt).toBe(after.lateTimestampAt!.toISOString());
    });
  });
});
