import '../test-db';
import fs from 'fs';
import os from 'os';
import path from 'path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { DEFAULT_TENANT_SLUG } from '../../constants';
import { AppError } from '../../errors';

// `lp` no existe en el entorno de tests: se sustituye execFile y se comprueban los argumentos
const execFileMock = jest.fn((_cmd: string, _args: string[], cb: (err: Error | null, out?: string, errOut?: string) => void) => cb(null, '', ''));
jest.mock('child_process', () => ({ ...jest.requireActual('child_process'), execFile: (...a: Parameters<typeof execFileMock>) => execFileMock(...a) }));

import { PrintService, resolvePrintTarget } from '../../services/print.service';
import { logger } from '../../lib/logger';

/** Regresión de L8 (impresión con CUPS_SERVER) y L9 (perfil global, subidas sin PDF huérfano). */
describe('L8 · impresión configurable con CUPS_SERVER', () => {
  const pdf = path.join(os.tmpdir(), `l8-${process.pid}.pdf`);
  const saved = { CUPS_SERVER: process.env.CUPS_SERVER, IS_DOCKER: process.env.IS_DOCKER };
  let t: Awaited<ReturnType<typeof makeTenant>>;

  beforeAll(async () => {
    fs.writeFileSync(pdf, MINIMAL_PDF);
    t = await makeTenant();
    await prisma.setting.create({ data: { tenantId: t.tenant.id, key: 'printer_name', value: 'Planta-3' } });
  });
  afterAll(() => {
    fs.rmSync(pdf, { force: true });
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  });
  beforeEach(() => { execFileMock.mockClear(); delete process.env.CUPS_SERVER; delete process.env.IS_DOCKER; });

  it('resolvePrintTarget: con CUPS_SERVER usa `lp -h`; sin él, CUPS local fuera de Docker', () => {
    expect(resolvePrintTarget({ CUPS_SERVER: 'cups.hospital.local:631' }, 'linux')).toEqual({ serverArgs: ['-h', 'cups.hospital.local:631'] });
    expect(resolvePrintTarget({ CUPS_SERVER: '/run/cups/cups.sock' }, 'linux')).toEqual({ serverArgs: ['-h', '/run/cups/cups.sock'] });
    expect(resolvePrintTarget({}, 'linux')).toEqual({ serverArgs: [] });
  });

  it('sin configuración en Docker o en Windows → AppError 503 claro (PRINT_NOT_CONFIGURED)', () => {
    for (const [env, platform] of [[{ IS_DOCKER: 'true' }, 'linux'], [{}, 'win32']] as const) {
      let err: unknown;
      try { resolvePrintTarget(env, platform); } catch (e) { err = e; }
      expect(err).toBeInstanceOf(AppError);
      expect(err).toMatchObject({ statusCode: 503, code: 'PRINT_NOT_CONFIGURED' });
      expect((err as Error).message).toMatch(/CUPS_SERVER/);
    }
  });

  it('un CUPS_SERVER con caracteres extraños (inyección de argumentos) se rechaza', () => {
    for (const bad of ['-o evil', 'host;rm -rf /', 'a b', 'host:99999999']) {
      expect(() => resolvePrintTarget({ CUPS_SERVER: bad }, 'linux')).toThrow(/CUPS_SERVER no es válido/);
    }
  });

  it('printDocument pasa el servidor a lp antes de la impresora', async () => {
    process.env.CUPS_SERVER = 'cups:631';
    await PrintService.printDocument(t.tenant.id, pdf);
    expect(execFileMock).toHaveBeenCalledTimes(1);
    expect(execFileMock.mock.calls[0][0]).toBe('lp');
    expect(execFileMock.mock.calls[0][1]).toEqual(['-h', 'cups:631', '-d', 'Planta-3', pdf]);
  });

  it('en Docker sin CUPS_SERVER no llega a ejecutar lp', async () => {
    process.env.IS_DOCKER = 'true';
    await expect(PrintService.printDocument(t.tenant.id, pdf)).rejects.toMatchObject({ statusCode: 503, code: 'PRINT_NOT_CONFIGURED' });
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('si falta el cliente lp (ENOENT) el error lo dice, sin detalles internos', async () => {
    execFileMock.mockImplementationOnce((_c, _a, cb) => cb(Object.assign(new Error('spawn lp ENOENT /usr/bin'), { code: 'ENOENT' })));
    const quiet = jest.spyOn(logger, 'error').mockImplementation(() => {});
    await expect(PrintService.printDocument(t.tenant.id, pdf)).rejects.toMatchObject({ statusCode: 503, message: expect.stringContaining('cups-client') });
    quiet.mockRestore();
  });
});

describe('L9 · perfil global y subidas', () => {
  let root: Awaited<ReturnType<typeof makeTenant>>;
  let other: Awaited<ReturnType<typeof makeTenant>>;
  let itRoot: string; let nurseRoot: string; let saToken: string;
  const pendingDir = (tenantId: string) => path.join(process.cwd(), 'uploads', tenantId, 'pending');
  const pendingFiles = (tenantId: string) => (fs.existsSync(pendingDir(tenantId)) ? fs.readdirSync(pendingDir(tenantId)) : []);

  beforeAll(async () => {
    root = await prisma.tenant.findUnique({ where: { slug: DEFAULT_TENANT_SLUG } })
      .then(async (existing) => existing ? { tenant: existing, password: '' } : makeTenant({ slug: DEFAULT_TENANT_SLUG }));
    if (!root.password) throw new Error('el departamento por defecto ya existía en la BD de tests');
    other = await makeTenant();
    await makeUser(root.tenant.id, 'IT', { operatorId: 'ROOT-IT-L9', pin: '2222' });
    await makeUser(root.tenant.id, 'nurse', { operatorId: 'ROOT-ENF-L9', pin: '3333' });
    await makeUser(other.tenant.id, 'IT', { operatorId: 'OTHER-IT-L9', pin: '1111' });
    itRoot = await sessionFor(root.tenant, root.password, 'ROOT-IT-L9', '2222');
    nurseRoot = await sessionFor(root.tenant, root.password, 'ROOT-ENF-L9', '3333');
    const sa = await prisma.superAdmin.create({ data: { username: 'sa-l9', name: 'Root L9', password: await bcrypt.hash('x', 4) } });
    saToken = jwt.sign({ userId: sa.id, role: 'SUPERADMIN', name: 'Root L9' }, process.env.SUPERADMIN_JWT_SECRET!, {
      issuer: 'clinicsign-auth', audience: 'clinicsign-tablet', expiresIn: '1h',
    });
  });
  afterAll(async () => {
    for (const t of [root, other]) fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
    await prisma.$disconnect(); removeTestDb();
  });

  const globalName = () => prisma.setting.findUnique({ where: { tenantId_key: { tenantId: root.tenant.id, key: 'global_center_name' } } });
  const putProfile = (tenantId: string, token: string, name: string) =>
    api().put('/api/settings/tenant-profile').set('X-Tenant-Id', tenantId).set('Authorization', `Bearer ${token}`).send({ name });

  describe('perfil global (PUT /api/settings/tenant-profile)', () => {
    it('un profesional de otro departamento recibe 403 y el perfil no cambia (ADR-0018: no hay IT de departamento)', async () => {
      await makeUser(other.tenant.id, 'nurse', { operatorId: 'OTHER-ENF-L9', pin: '4444' });
      const nurseOther = await sessionFor(other.tenant, other.password, 'OTHER-ENF-L9', '4444');
      const res = await putProfile(other.tenant.id, nurseOther, 'Hospital pirata');
      expect(res.status).toBe(403);
      expect((await globalName())?.value).not.toBe('Hospital pirata');
    });

    it('un profesional que no es IT del departamento por defecto recibe 403', async () => {
      expect((await putProfile(root.tenant.id, nurseRoot, 'Enfermería')).status).toBe(403);
    });

    it('el IT global lo edita y queda auditado con su operador', async () => {
      const res = await putProfile(root.tenant.id, itRoot, 'Hospital Central');
      expect(res.status).toBe(200);
      expect((await globalName())?.value).toBe('Hospital Central');
      const log = await prisma.auditLog.findFirst({ where: { tenantId: root.tenant.id, eventType: 'SETTING_CHANGED' }, orderBy: { chainSeq: 'desc' } });
      expect(log).toMatchObject({ operatorId: 'SUPERADMIN:ROOT-IT-L9', description: expect.stringContaining('global_center_name') });
    });

    it('el SuperAdmin lo edita (impersonando cualquier departamento) y se audita como SUPERADMIN', async () => {
      const res = await api().put('/api/settings/tenant-profile').set('X-Tenant-Id', other.tenant.id).set('X-Impersonate-Tenant-Id', other.tenant.id)
        .set('Authorization', `Bearer ${saToken}`).send({ name: 'Hospital SA' });
      expect(res.status).toBe(200);
      expect((await globalName())?.value).toBe('Hospital SA');
      const log = await prisma.auditLog.findFirst({ where: { tenantId: root.tenant.id, eventType: 'SETTING_CHANGED' }, orderBy: { chainSeq: 'desc' } });
      expect(log?.operatorId).toBe('SUPERADMIN:Root L9');
    });

    it('ADR-0018: una cuenta SuperAdmin desactivada deja de poder editarlo con la sesión que tenía abierta', async () => {
      const token = await sessionFor(root.tenant, root.password, 'ROOT-IT-L9', '2222');
      await prisma.superAdmin.update({ where: { username: 'ROOT-IT-L9' }, data: { isActive: false } });
      expect((await putProfile(root.tenant.id, token, 'Tras desactivar')).status).toBe(401);
      await prisma.superAdmin.update({ where: { username: 'ROOT-IT-L9' }, data: { isActive: true } });
      itRoot = await sessionFor(root.tenant, root.password, 'ROOT-IT-L9', '2222');
    });
  });

  describe('subida de documentos sin PDF huérfano', () => {
    const upload = (fields: Record<string, string>, file: Buffer = MINIMAL_PDF) => {
      let req = api().post('/api/documents/upload').set('X-Tenant-Id', root.tenant.id).set('Authorization', `Bearer ${itRoot}`);
      for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
      return req.attach('pdf', file, { filename: 'a.pdf', contentType: 'application/pdf' });
    };

    it('datos inválidos (falta originPc) → 400 y el PDF subido se borra', async () => {
      const before = pendingFiles(root.tenant.id).length;
      const res = await upload({ filename: 'consentimiento.pdf' });
      expect(res.status).toBe(400);
      expect(pendingFiles(root.tenant.id)).toHaveLength(before);
    });

    it('archivo que no es PDF → 415 y se borra', async () => {
      const before = pendingFiles(root.tenant.id).length;
      const res = await upload({ filename: 'x.pdf', originPc: 'PC' }, Buffer.from('no soy un pdf'));
      expect(res.status).toBe(415);
      expect(pendingFiles(root.tenant.id)).toHaveLength(before);
    });

    it('plantilla inexistente (falla la inserción en BD) → error y el PDF se borra; no queda documento', async () => {
      const before = pendingFiles(root.tenant.id).length;
      const quiet = jest.spyOn(logger, 'error').mockImplementation(() => {});
      const res = await upload({ filename: 'y.pdf', originPc: 'PC-L9', templateId: 'no-existe' });
      quiet.mockRestore();
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(pendingFiles(root.tenant.id)).toHaveLength(before);
      expect(await prisma.document.count({ where: { tenantId: root.tenant.id, originPc: 'PC-L9' } })).toBe(0);
    });

    it('una subida válida conserva su PDF', async () => {
      const before = pendingFiles(root.tenant.id).length;
      const res = await upload({ filename: 'ok.pdf', originPc: 'PC' });
      expect(res.status).toBe(201);
      expect(pendingFiles(root.tenant.id)).toHaveLength(before + 1);
    });
  });
});
