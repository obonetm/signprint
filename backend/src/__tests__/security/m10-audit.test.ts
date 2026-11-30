import '../test-db';
import fs from 'fs';
import path from 'path';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { removeTestDb } from '../test-db';
import { api, deviceTokenFor, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { DEFAULT_TENANT_SLUG } from '../../constants';
import { audit } from '../../services/audit.service';
import { logger } from '../../lib/logger';
import type { Test } from 'supertest';

// Ni impresora real ni motor Python en el test
jest.mock('../../services/print.service', () => ({
  PrintService: { printDocument: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../services/tsa.service', () => ({
  TsaService: {
    validateCertificate: jest.fn().mockResolvedValue({
      subject: 'CN=Sello Dept', issuer: 'CN=Sello Dept', not_after: '2027-06-01', days_remaining: 213, self_signed: true,
    }),
  },
}));

/** Regresión de M10-base: eventos de seguridad registrados con el operador del token. */
describe('M10 · servicio de auditoría', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let root: Awaited<ReturnType<typeof makeTenant>>;
  let nurse: string; let itToken: string;
  const dirs: string[] = [];

  const logs = (eventType: string, tenantId = t.tenant.id) =>
    prisma.auditLog.findMany({ where: { tenantId, eventType }, orderBy: { timestamp: 'asc' } });
  const as = (token: string, req: Test) => req.set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`);
  const newDoc = async () => {
    const rel = `${t.tenant.id}/pending/m10-${Math.random().toString(36).slice(2)}.pdf`;
    const full = path.join(process.cwd(), 'uploads', rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, MINIMAL_PDF);
    return prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'f.pdf', pdfFilePath: rel } });
  };

  beforeAll(async () => {
    t = await makeTenant();
    root = await makeTenant({ slug: DEFAULT_TENANT_SLUG });
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-1', pin: '1111' });
    await makeUser(t.tenant.id, 'IT', { operatorId: 'IT-1', pin: '2222' });
    nurse = await sessionFor(t.tenant, t.password, 'ENF-1', '1111');
    itToken = await sessionFor(t.tenant, t.password, 'IT-1', '2222');
    dirs.push(path.join(process.cwd(), 'uploads', t.tenant.id));
  });
  afterAll(async () => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    fs.rmSync(path.join(process.cwd(), 'uploads', 'certs', `${t.tenant.id}.p12`), { force: true });
    await prisma.$disconnect(); removeTestDb();
  });

  describe('audit()', () => {
    it('documentId es opcional', async () => {
      await audit({ tenantId: t.tenant.id, eventType: 'SETTING_CHANGED', operatorId: 'X', description: 'sin documento' });
      const row = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: t.tenant.id, description: 'sin documento' } });
      expect(row.documentId).toBeNull();
    });

    it('nunca lanza: si falla, lo registra en el log del servidor', async () => {
      const spy = jest.spyOn(logger, 'error').mockImplementation(() => {});
      await expect(audit({ tenantId: 'no-existe', eventType: 'LOGIN_OK', operatorId: 'X', description: 'x' })).resolves.toBeUndefined();
      expect(spy).toHaveBeenCalledWith(expect.objectContaining({ err: expect.anything() }), expect.stringContaining('[Audit]'));
      spy.mockRestore();
    });
  });

  describe('login de profesional', () => {
    const login = async (operatorId: string, pin: string) => {
      const deviceToken = await deviceTokenFor(t.tenant.slug, t.password);
      return api().post('/api/users/login').set('X-Tenant-Id', t.tenant.id).set('X-Device-Token', deviceToken).send({ operatorId, pin });
    };

    it('LOGIN_OK con el operador autenticado', async () => {
      const before = (await logs('LOGIN_OK')).length;
      expect((await login('ENF-1', '1111')).status).toBe(200);
      const after = await logs('LOGIN_OK');
      expect(after).toHaveLength(before + 1);
      expect(after.at(-1)!.operatorId).toBe('ENF-1');
      expect(after.at(-1)!.documentId).toBeNull();
    });

    it('LOGIN_FAILED por PIN incorrecto y por profesional inexistente, sin el PIN en la descripción', async () => {
      expect((await login('ENF-1', '9876')).status).toBe(401);
      expect((await login('NADIE', '5432')).status).toBe(401);
      const failed = await logs('LOGIN_FAILED');
      expect(failed.map(l => l.operatorId)).toEqual(expect.arrayContaining(['ENF-1', 'NADIE']));
      for (const l of failed) {
        expect(l.description).not.toContain('9876');
        expect(l.description).not.toContain('5432');
      }
    });
  });

  describe('login de SuperAdmin (se registra en el departamento por defecto)', () => {
    beforeAll(async () => {
      await prisma.superAdmin.create({ data: { username: 'sa-m10', name: 'Root M10', password: await bcrypt.hash('Correcta-123', 4) } });
    });

    it('LOGIN_OK y LOGIN_FAILED', async () => {
      expect((await api().post('/api/superadmin/login').send({ username: 'sa-m10', password: 'mala-clave' })).status).toBe(401);
      expect((await api().post('/api/superadmin/login').send({ username: 'sa-m10', password: 'Correcta-123' })).status).toBe(200);

      const failed = await logs('LOGIN_FAILED', root.tenant.id);
      expect(failed.at(-1)!.operatorId).toBe('SUPERADMIN:sa-m10');
      expect(failed.at(-1)!.description).not.toContain('mala-clave');
      const ok = await logs('LOGIN_OK', root.tenant.id);
      expect(ok.at(-1)!.operatorId).toBe('SUPERADMIN:sa-m10');
    });
  });

  describe('documentos', () => {
    it('DOCUMENT_DOWNLOADED con el operador del token (no el del cuerpo ni cabeceras)', async () => {
      const doc = await newDoc();
      const res = await as(nurse, api().get(`/api/documents/${doc.id}/download`)).set('X-Operator-Id', 'SUPLANTADO').send({ operatorId: 'SUPLANTADO' });
      expect(res.status).toBe(200);
      const rows = await prisma.auditLog.findMany({ where: { documentId: doc.id, eventType: 'DOCUMENT_DOWNLOADED' } });
      expect(rows).toHaveLength(1);
      expect(rows[0].operatorId).toBe('ENF-1');
    });

    it('DOCUMENT_PRINTED con el operador del token', async () => {
      const doc = await newDoc();
      const res = await as(nurse, api().post(`/api/documents/${doc.id}/print`)).send({ operatorId: 'SUPLANTADO' });
      expect(res.status).toBe(200);
      const rows = await prisma.auditLog.findMany({ where: { documentId: doc.id, eventType: 'DOCUMENT_PRINTED' } });
      expect(rows).toHaveLength(1);
      expect(rows[0].operatorId).toBe('ENF-1');
    });

    it('una descarga denegada (documento ajeno) no deja evento', async () => {
      const other = await makeTenant();
      const foreign = await prisma.document.create({ data: { tenantId: other.tenant.id, originPc: 'PC', filename: 'f.pdf', pdfFilePath: 'x.pdf' } });
      expect((await as(nurse, api().get(`/api/documents/${foreign.id}/download`))).status).toBe(404);
      expect(await prisma.auditLog.count({ where: { documentId: foreign.id } })).toBe(0);
    });
  });

  describe('ajustes y certificado', () => {
    it('SETTING_CHANGED registra la clave pero nunca el valor', async () => {
      const value = 'Impresora-Planta-3-VALOR-UNICO';
      const res = await as(itToken, api().put('/api/settings/printer_name')).send({ value });
      expect(res.status).toBe(200);
      const rows = await logs('SETTING_CHANGED');
      const row = rows.find(r => r.description.includes('printer_name'))!;
      expect(row).toBeDefined();
      expect(row.operatorId).toBe('SUPERADMIN:IT-1');
      expect(row.description).not.toContain(value);
      expect(JSON.stringify(rows)).not.toContain(value);
    });

    it('CERTIFICATE_UPLOADED (certificado del hospital, ADR-0019) en la auditoría global, con el SuperAdmin y sin la contraseña', async () => {
      const sa = await prisma.superAdmin.create({ data: { username: 'sa-cert', name: 'Cert', password: await bcrypt.hash('x', 4) } });
      const saToken = jwt.sign({ userId: sa.id, role: 'SUPERADMIN', name: 'Cert' }, process.env.SUPERADMIN_JWT_SECRET!, {
        issuer: 'clinicsign-auth', audience: 'clinicsign-tablet', expiresIn: '1h',
      });
      const res = await api().post('/api/superadmin/seal-certificate').set('Authorization', `Bearer ${saToken}`)
        .field('password', 'clave-p12-secreta')
        .attach('certificate', Buffer.from([0x30, 0x82, 0x01, 0x00]), { filename: 'c.p12', contentType: 'application/x-pkcs12' });
      expect(res.status).toBe(200);
      const rows = await logs('CERTIFICATE_UPLOADED', root.tenant.id);
      expect(rows).toHaveLength(1);
      expect(rows[0].operatorId).toBe('SUPERADMIN:Cert');
      expect(rows[0].description).not.toContain('clave-p12-secreta');
    });
  });

  describe('impersonación de SuperAdmin', () => {
    it('IMPERSONATION al entrar por checkRole en el departamento', async () => {
      const sa = await prisma.superAdmin.create({ data: { username: 'sa-imp', name: 'Imp', password: await bcrypt.hash('x', 4) } });
      const saToken = jwt.sign({ userId: sa.id, role: 'SUPERADMIN', name: 'Imp' }, process.env.SUPERADMIN_JWT_SECRET!, {
        issuer: 'clinicsign-auth', audience: 'clinicsign-tablet', expiresIn: '1h',
      });
      const res = await api().get('/api/settings/agent-key?x=1')
        .set('X-Tenant-Id', t.tenant.id).set('X-Impersonate-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${saToken}`);
      expect(res.status).toBe(200);

      // ADR-0018: los «IT» de las otras pruebas también son SuperAdmin; aquí solo cuentan los accesos de esta cuenta
      const rows = (await logs('IMPERSONATION')).filter(r => r.operatorId === 'SUPERADMIN:Imp');
      expect(rows).toHaveLength(1);
      expect(rows[0].description).toContain('GET /api/settings/agent-key');
      expect(rows[0].description).not.toContain('x=1');
    });
  });
});
