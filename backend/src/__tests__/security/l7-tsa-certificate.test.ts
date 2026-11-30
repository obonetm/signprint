import '../test-db';
import fs from 'fs';
import path from 'path';
import { removeTestDb } from '../test-db';
import { api, deviceTokenOf, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor, logged } from '../helpers';
import { getTsaPolicy, TSA_UNAVAILABLE_MARK } from '../../services/tsa.service';
import { verifyAuditChain } from '../../services/audit.service';
import {
  certificatePath, checkCertificateExpiry, describeExpiry, getCertificateStatus,
} from '../../services/certificate-expiry.service';
import { SEAL_CERTIFICATE_SETTING_KEY, saveSealCertificate } from '../../services/seal-certificate.service';
import { logger } from '../../lib/logger';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ELEMENTS = [{ tipo: 'firma', valor: PNG, x: 10, y: 10, width: 100, height: 40, pagina: 1 }];
const DAY = 24 * 60 * 60 * 1000;

const signedPdf = (timestampStatus?: string) =>
  new Response(Buffer.from('%PDF-1.7 /ByteRange firmado'), {
    status: 200,
    headers: { 'Content-Type': 'application/pdf', ...(timestampStatus ? { 'X-Timestamp-Status': timestampStatus } : {}) },
  });
const engineJson = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Regresión de L7: política ante la caída de la TSA y aviso de caducidad del certificado. */
describe('L7 · firma resiliente', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let nurse: string;
  let itToken: string;
  let fetchSpy: jest.SpyInstance;
  const savedPolicy = process.env.TSA_POLICY;

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-L7', pin: '1357' });
    await makeUser(t.tenant.id, 'IT', { operatorId: 'IT-L7', pin: '2468' });
    nurse = await sessionFor(t.tenant, t.password, 'ENF-L7', '1357');
    itToken = await sessionFor(t.tenant, t.password, 'IT-L7', '2468');
  });
  afterAll(async () => {
    if (savedPolicy === undefined) delete process.env.TSA_POLICY; else process.env.TSA_POLICY = savedPolicy;
    fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
    fs.rmSync(certificatePath(t.tenant.id), { force: true });
    await prisma.$disconnect(); removeTestDb();
  });
  beforeEach(() => { fetchSpy = jest.spyOn(global, 'fetch'); });
  afterEach(() => { fetchSpy.mockRestore(); delete process.env.TSA_POLICY; });

  /** Documento reclamado por la enfermera, listo para firmar. */
  async function claimedDocument() {
    const rel = `${t.tenant.id}/pending/l7-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`;
    const full = path.join(process.cwd(), 'uploads', rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, MINIMAL_PDF);
    const doc = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'x.pdf', pdfFilePath: rel } });
    const claim = await api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', deviceTokenOf(nurse)).send({ tabletId: 'TAB-L7' });
    expect(claim.status).toBe(200);
    return { doc, version: claim.body.document.version as number };
  }
  const sign = (id: string, version: number) =>
    api().post(`/api/documents/${id}/sign`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', deviceTokenOf(nurse)).send({ elements: ELEMENTS, version });

  describe('TSA_POLICY', () => {
    it('por defecto es strict (ADR-0002); strict y fallback se aceptan; un valor desconocido se trata como strict', () => {
      const quiet = jest.spyOn(logger, 'error').mockImplementation(() => {});
      expect(getTsaPolicy({})).toBe('strict');
      expect(getTsaPolicy({ TSA_POLICY: ' STRICT ' })).toBe('strict');
      expect(getTsaPolicy({ TSA_POLICY: 'fallback' })).toBe('fallback');
      expect(getTsaPolicy({ TSA_POLICY: 'a-veces' })).toBe('strict');
      quiet.mockRestore();
    });

    it('el backend envía su política al motor en cada firma', async () => {
      process.env.TSA_POLICY = 'strict';
      fetchSpy.mockResolvedValue(signedPdf('stamped'));
      const { doc, version } = await claimedDocument();
      expect((await sign(doc.id, version)).status).toBe(200);
      const form = (fetchSpy.mock.calls[0][1] as RequestInit).body as FormData;
      expect(form.get('tsa_policy')).toBe('strict');
    });
  });

  describe('fallback: TSA caída', () => {
    it('firma, marca DOCUMENT_SIGNED y añade TSA_UNAVAILABLE en la misma cadena de auditoría', async () => {
      process.env.TSA_POLICY = 'fallback'; // solo desarrollo y demo (ADR-0002); por defecto es strict
      const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
      fetchSpy.mockResolvedValue(signedPdf('unavailable'));
      const { doc, version } = await claimedDocument();

      const res = await sign(doc.id, version);
      expect(res.status).toBe(200);
      expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).status).toBe('COMPLETED');

      const logs = await prisma.auditLog.findMany({ where: { documentId: doc.id }, orderBy: { chainSeq: 'asc' } });
      const signed = logs.find(l => l.eventType === 'DOCUMENT_SIGNED');
      const tsa = logs.find(l => l.eventType === 'TSA_UNAVAILABLE');
      expect(signed?.description).toContain(TSA_UNAVAILABLE_MARK);
      expect(tsa).toBeDefined();
      expect(tsa!.operatorId).toBe('SYSTEM');
      expect(tsa!.hash).toBeTruthy(); // escrito por el servicio de auditoría, encadenado
      expect((await verifyAuditChain(t.tenant.id)).ok).toBe(true);
      warn.mockRestore();
    });

    it('con sello de tiempo (o TSA desactivada) no hay marca ni evento TSA_UNAVAILABLE', async () => {
      for (const status of ['stamped', 'disabled', undefined]) {
        fetchSpy.mockResolvedValue(signedPdf(status));
        const { doc, version } = await claimedDocument();
        expect((await sign(doc.id, version)).status).toBe(200);
        const logs = await prisma.auditLog.findMany({ where: { documentId: doc.id } });
        expect(logs.some(l => l.eventType === 'TSA_UNAVAILABLE')).toBe(false);
        expect(logs.find(l => l.eventType === 'DOCUMENT_SIGNED')!.description).not.toContain(TSA_UNAVAILABLE_MARK);
      }
    });
  });

  describe('strict: TSA caída', () => {
    it('el 503 del motor llega al cliente, el documento sigue en PROCESSING y no queda PDF firmado', async () => {
      process.env.TSA_POLICY = 'strict';
      fetchSpy.mockResolvedValue(engineJson(503, { detail: 'El servicio de sellado de tiempo (TSA) no responde y la política del centro exige sello de tiempo (TSA_POLICY=strict).' }));
      const { doc, version } = await claimedDocument();
      const res = await sign(doc.id, version);
      expect(res.status).toBe(503);
      expect(res.body.error).toContain('TSA');
      const row = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
      expect(row.status).toBe('PROCESSING');
      expect(row.signedPdfPath).toBeNull();
    });

    it('defensa en profundidad: si el motor devuelve un PDF sin sello de tiempo con strict, no se acepta: queda pendiente de sello (ADR-0010)', async () => {
      process.env.TSA_POLICY = 'strict';
      fetchSpy.mockResolvedValue(signedPdf('unavailable'));
      const { doc, version } = await claimedDocument();
      const res = await sign(doc.id, version);
      expect(res.status).toBe(202);
      expect(res.body.pending).toBe(true);
      const row = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
      expect(row.status).toBe('PENDING_TIMESTAMP');
      expect(row.signedPdfPath).toBeNull(); // no se guardó el PDF sin sello de tiempo
      const pending = await prisma.pendingSeal.findUniqueOrThrow({ where: { documentId: doc.id } });
      expect(pending.state).toBe('PENDING');
      expect(pending.payload).not.toContain(doc.id); // la orden de sellado va cifrada
    });
  });

  describe('caducidad del certificado de sello del hospital (ADR-0018)', () => {
    const now = new Date('2026-11-01T10:00:00Z');
    const setNotAfter = (notAfter: Date) => saveSealCertificate(Buffer.from([0x30, 0x01]), 'pw', {
      subject: 'CN=Hospital', issuer: 'CN=CA', notAfter: notAfter.toISOString(), selfSigned: false,
    });
    afterEach(() => prisma.installationSetting.deleteMany({ where: { key: SEAL_CERTIFICATE_SETTING_KEY } }));

    it('describeExpiry: aviso por debajo de 30 días, caducado y sin fecha', () => {
      expect(describeExpiry(new Date(now.getTime() + 10 * DAY).toISOString(), now)).toMatchObject({ daysRemaining: 10, expiringSoon: true, expired: false });
      expect(describeExpiry(new Date(now.getTime() + 90 * DAY).toISOString(), now)).toMatchObject({ daysRemaining: 90, expiringSoon: false });
      expect(describeExpiry(new Date(now.getTime() - DAY).toISOString(), now)).toMatchObject({ expired: true, expiringSoon: false });
      expect(describeExpiry(null, now)).toMatchObject({ notAfter: null, expiringSoon: false, expired: false });
    });

    it('GET /api/certificate muestra a IT la caducidad del certificado del hospital, sin secretos', async () => {
      const notAfter = new Date(Date.now() + 20 * DAY);
      await setNotAfter(notAfter);
      const status = await api().get('/api/certificate').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${itToken}`);
      expect(status.status).toBe(200);
      expect(status.body).toMatchObject({ configured: true, subject: 'CN=Hospital', notAfter: notAfter.toISOString(), expiringSoon: true, expired: false });
      expect(status.body.daysRemaining).toBeGreaterThanOrEqual(19);
      expect(JSON.stringify(status.body)).not.toMatch(/v2\.|"pw"/);
    });

    it('GET /api/certificate es solo para IT', async () => {
      const res = await api().get('/api/certificate').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`);
      expect(res.status).toBe(403);
    });

    it('el cron avisa en el log si faltan menos de 30 días y no avisa si queda margen', async () => {
      const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
      await setNotAfter(new Date(now.getTime() + 12 * DAY));
      expect(await checkCertificateExpiry(now)).toEqual({ daysRemaining: 12, expired: false });
      expect(logged(warn)).toMatch(/caduca en 12 día/);

      warn.mockClear();
      await setNotAfter(new Date(now.getTime() + 200 * DAY));
      expect(await checkCertificateExpiry(now)).toBeNull();
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    it('el cron marca como error un certificado ya caducado o a 7 días', async () => {
      const error = jest.spyOn(logger, 'error').mockImplementation(() => {});
      await setNotAfter(new Date(now.getTime() - 3 * DAY));
      expect(await checkCertificateExpiry(now)).toMatchObject({ expired: true });
      expect(logged(error)).toContain('CADUCÓ');
      error.mockClear();
      await setNotAfter(new Date(now.getTime() + 5 * DAY));
      expect(await checkCertificateExpiry(now)).toEqual({ daysRemaining: 5, expired: false });
      expect(logged(error)).toMatch(/caduca en 5 día/);
      error.mockRestore();
    });

    it('sin certificado del hospital y con certificados antiguos de departamento en disco, el cron lo avisa', async () => {
      const other = await makeTenant();
      fs.mkdirSync(path.dirname(certificatePath(other.tenant.id)), { recursive: true });
      fs.writeFileSync(certificatePath(other.tenant.id), Buffer.from([0x30, 0x01]));
      const error = jest.spyOn(logger, 'error').mockImplementation(() => {});
      try {
        expect(await getCertificateStatus(now)).toMatchObject({ configured: false });
        expect(await checkCertificateExpiry(now)).toBeNull();
        expect(logged(error)).toMatch(/ya no se usan.*SuperAdmin/);
      } finally {
        error.mockRestore();
        fs.rmSync(certificatePath(other.tenant.id), { force: true });
      }
    });
  });
});
