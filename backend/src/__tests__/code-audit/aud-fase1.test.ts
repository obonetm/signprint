import '../test-db';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, prisma, sessionFor, MINIMAL_PDF } from '../helpers';
import * as deviceRegistry from '../../services/device-registry.service';
import { expirePendingDocuments } from '../../services/cron.service';
import { SocketService } from '../../services/socket.service';
import { logger } from '../../lib/logger';

/**
 * Regresiones de la fase 1 de AUDITORIA.md: SEC-1, SEC-4, ROB-3, ROB-11 y ROB-12.
 * Cada caso falla con el código anterior a la corrección.
 */
describe('AUDITORÍA · fase 1 (backend)', () => {
  beforeAll(() => {
    jest.spyOn(SocketService, 'emitToTenant').mockImplementation(() => undefined);
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    await prisma.$disconnect();
    removeTestDb();
  });

  describe('SEC-1 · SuperAdmin no recibe el hash de la contraseña del departamento', () => {
    it('GET, POST y PUT de /api/superadmin/tenants omiten `password`', async () => {
      const sa = await prisma.superAdmin.create({ data: { username: `sa-aud-${Date.now()}`, name: 'SA', password: await bcrypt.hash('clave-del-superadmin', 4) } });
      const { body } = await api().post('/api/superadmin/login').send({ username: sa.username, password: 'clave-del-superadmin' });
      const auth = <T extends { set: (k: string, v: string) => T }>(r: T) => r.set('Authorization', `Bearer ${body.token}`);
      await makeTenant();

      const noSecret = (payload: unknown) => {
        const text = JSON.stringify(payload);
        expect(text).not.toMatch(/"password"/);
        expect(text).not.toMatch(/\$2[aby]\$/); // ningún hash bcrypt
      };

      const list = await auth(api().get('/api/superadmin/tenants'));
      expect(list.status).toBe(200);
      expect(list.body.length).toBeGreaterThan(0);
      expect(list.body[0]).toMatchObject({ id: expect.any(String), slug: expect.any(String), _count: expect.any(Object) });
      noSecret(list.body);

      const created = await auth(api().post('/api/superadmin/tenants')).send({ name: 'Aud', slug: `aud-${Date.now()}`, password: 'inicial-del-sa-1' });
      expect(created.status).toBe(201);
      noSecret(created.body);

      const updated = await auth(api().put(`/api/superadmin/tenants/${created.body.id}`)).send({ name: 'Aud 2', password: 'restablecida-1234' });
      expect(updated.status).toBe(200);
      expect(updated.body.name).toBe('Aud 2');
      noSecret(updated.body);
    });
  });

  describe('SEC-4 · requireDeviceOrUser falla en cerrado', () => {
    it('si no se puede consultar el inventario, la tablet no pasa (503), en vez de contar como válida', async () => {
      const t = await makeTenant();
      const login = await api().post('/api/tenants/login').send({ slug: t.tenant.slug, password: t.password });
      expect(login.status).toBe(200);
      const users = () => api().get('/api/users').set('X-Tenant-Id', t.tenant.id).set('X-Device-Token', login.body.deviceToken);
      expect((await users()).status).toBe(200);

      const spy = jest.spyOn(deviceRegistry, 'isTabletUsable').mockRejectedValueOnce(new Error('57P01: terminating connection due to administrator command'));
      const res = await users();
      spy.mockRestore();
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('DEVICE_CHECK_UNAVAILABLE');
    });
  });

  describe('ROB-3 · la caducidad no audita un borrado que no ocurrió', () => {
    let tenantId: string;
    beforeAll(async () => { tenantId = (await makeTenant()).tenant.id; });
    afterAll(() => fs.rmSync(path.join(process.cwd(), 'uploads', tenantId), { recursive: true, force: true }));

    async function markedDoc(name: string, createFile: boolean) {
      const rel = path.join(tenantId, 'pending', name);
      const abs = path.join(process.cwd(), 'uploads', rel);
      if (createFile) {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, 'pdf');
      }
      const doc = await prisma.document.create({ data: { tenantId, originPc: 'PC-AUD', filename: name, status: 'MARKING_FOR_DELETION', pdfFilePath: rel } });
      return { doc, abs, rel };
    }

    it('si el borrado falla por permisos, el documento sigue pendiente de borrar y no se audita', async () => {
      const { doc, abs, rel } = await markedDoc('sin-permiso.pdf', true);
      const errSpy = jest.spyOn(logger, 'error').mockImplementation(() => logger);
      const unlink = jest.spyOn(fs.promises, 'unlink').mockRejectedValueOnce(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
      try {
        expect(await expirePendingDocuments()).toBe(0);
      } finally {
        unlink.mockRestore();
        errSpy.mockRestore();
      }
      const row = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
      expect(row.status).toBe('MARKING_FOR_DELETION');
      expect(row.pdfFilePath).toBe(rel);
      expect(fs.existsSync(abs)).toBe(true);
      expect(await prisma.auditLog.count({ where: { documentId: doc.id } })).toBe(0);

      // En la pasada siguiente, ya sin el fallo, se completa
      expect(await expirePendingDocuments()).toBe(1);
      expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).status).toBe('EXPIRED');
      expect(fs.existsSync(abs)).toBe(false);
    });

    it('si el archivo ya no existe (ENOENT), caduca con normalidad', async () => {
      const { doc } = await markedDoc('ya-borrado.pdf', false);
      expect(await expirePendingDocuments()).toBe(1);
      expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).status).toBe('EXPIRED');
      expect(await prisma.auditLog.count({ where: { documentId: doc.id, eventType: 'DOCUMENT_EXPIRED' } })).toBe(1);
    });
  });

  describe('ROB-11 y ROB-12 · auditoría y TOTP de IT', () => {
    async function itSession() {
      const t = await makeTenant();
      const { user, pin } = await makeUser(t.tenant.id, 'IT');
      const token = await sessionFor(t.tenant, t.password, user.operatorId, pin);
      return { ...t, user, token };
    }

    it('cancelar por la API v1 deja una sola entrada DOCUMENT_CANCELLED, con el texto de la API', async () => {
      const s = await itSession();
      const keyRes = await api().post('/api/settings/api-keys').set('X-Tenant-Id', s.tenant.id).set('Authorization', `Bearer ${s.token}`)
        .send({ name: 'HIS', scopes: ['documents:create', 'documents:read'] });
      expect(keyRes.status).toBe(201);
      const key = keyRes.body.key as string;
      const created = await api().post('/api/v1/documents').set('Authorization', `Bearer ${key}`)
        .attach('pdf', MINIMAL_PDF, { filename: 'c.pdf', contentType: 'application/pdf' });
      expect(created.status).toBe(201);

      expect((await api().post(`/api/v1/documents/${created.body.id}/cancel`).set('X-Api-Key', key)).status).toBe(200);
      const entries = await prisma.auditLog.findMany({ where: { documentId: created.body.id, eventType: 'DOCUMENT_CANCELLED' } });
      expect(entries).toHaveLength(1);
      expect(entries[0].description).toBe('Documento pendiente cancelado por la API v1.');
    });

    it('la cuenta TOTP de IT se etiqueta con su operador y su departamento, no con «@»', async () => {
      const s = await itSession();
      const setup = await api().post('/api/users/me/totp/setup').set('X-Tenant-Id', s.tenant.id).set('Authorization', `Bearer ${s.token}`);
      expect(setup.status).toBe(200);
      const url = decodeURIComponent(setup.body.otpauthUrl as string);
      expect(url).toContain(`${s.user.operatorId}@${s.tenant.name}`);
    });
  });
});
