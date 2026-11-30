import '../test-db';
import http from 'http';
import bcrypt from 'bcryptjs';
import { AddressInfo } from 'net';
import { Server } from 'socket.io';
import { io as connectClient, Socket as ClientSocket } from 'socket.io-client';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, prisma, sessionFor } from '../helpers';
import { registerSocketHandlers } from '../../socket/socket-auth';
import { MUST_CHANGE_SECRET_CODE } from '../../constants';

/**
 * AUDITORIA fase 6: las mismas reglas de sesión en todos los puntos de entrada (checkRole, requireGlobalAdmin,
 * requireSuperAdmin, requireDeviceOrUser y el socket). Los casos de SuperAdmin en el socket (SEC-3) y en
 * requireDeviceOrUser fallaban antes de unificarlos.
 */
describe('AUDITORÍA · fase 6 (autenticación unificada)', () => {
  const env = { ...process.env };
  let server: http.Server; let io: Server; let url: string;
  const clients: ClientSocket[] = [];
  let t: Awaited<ReturnType<typeof makeTenant>>;

  beforeAll(async () => {
    t = await makeTenant();
    server = http.createServer();
    io = new Server(server);
    registerSocketHandlers(io);
    await new Promise<void>(r => server.listen(0, r));
    url = `http://localhost:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => { process.env = { ...env }; });
  afterAll(async () => {
    clients.forEach(c => c.close());
    io.close();
    await new Promise(r => server.close(r));
    await prisma.$disconnect();
    removeTestDb();
  });

  async function superAdmin(opts: { mustChangeSecret?: boolean } = {}) {
    const username = `sa-f6-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const admin = await prisma.superAdmin.create({ data: { username, name: 'SA F6', password: await bcrypt.hash('clave-del-superadmin', 4), mustChangeSecret: !!opts.mustChangeSecret } });
    const res = await api().post('/api/superadmin/login').send({ username, password: 'clave-del-superadmin' });
    expect(res.status).toBe(200);
    return { admin, token: res.body.token as string };
  }

  const connect = (auth: Record<string, unknown>) => new Promise<{ error?: Error & { data?: { code?: string } } }>((resolve) => {
    const client = connectClient(url, { transports: ['websocket'], reconnection: false, auth });
    clients.push(client);
    client.once('connect', () => resolve({}));
    client.once('connect_error', (error) => resolve({ error }));
  });

  describe('socket', () => {
    it('SEC-3: un SuperAdmin sin TOTP no entra en la sala de un departamento si el 2FA es obligatorio', async () => {
      const { token } = await superAdmin();
      process.env.ADMIN_2FA_REQUIRED = 'true';
      const { error } = await connect({ token, impersonateTenantId: t.tenant.id });
      expect(error?.message).toMatch(/^AUTH_TOTP_ENROLLMENT_REQUIRED/);
    });

    it('sin 2FA obligatorio, el SuperAdmin impersonando sí conecta', async () => {
      const { token } = await superAdmin();
      expect((await connect({ token, impersonateTenantId: t.tenant.id })).error).toBeUndefined();
    });
  });

  describe('requireDeviceOrUser (GET /api/users) con un token de SuperAdmin impersonando', () => {
    const asSuperAdmin = (token: string) => api().get('/api/users')
      .set('X-Tenant-Id', t.tenant.id).set('X-Impersonate-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`);

    it('cuenta válida: entra', async () => {
      const { token } = await superAdmin();
      expect((await asSuperAdmin(token)).status).toBe(200);
    });

    it('cuenta con la contraseña inicial pendiente: no entra (antes no se comprobaba)', async () => {
      const { token } = await superAdmin({ mustChangeSecret: true });
      const res = await asSuperAdmin(token);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe(MUST_CHANGE_SECRET_CODE);
    });

    it('cuenta borrada después de emitir el token: no entra (antes no se comprobaba)', async () => {
      const { admin, token } = await superAdmin();
      await prisma.superAdmin.delete({ where: { id: admin.id } });
      expect((await asSuperAdmin(token)).status).toBe(401);
    });
  });

  describe('mismas reglas en el resto de puntos de entrada', () => {
    it('SuperAdmin sin TOTP con 2FA obligatorio: bloqueado en su panel, en la administración global y al impersonar; puede activarlo', async () => {
      const { token } = await superAdmin();
      process.env.ADMIN_2FA_REQUIRED = 'true';
      const auth = (r: ReturnType<ReturnType<typeof api>['get']>) => r.set('Authorization', `Bearer ${token}`);
      for (const res of [
        await auth(api().get('/api/superadmin/tenants')),
        await auth(api().get('/api/tenants')),
        await auth(api().get('/api/documents')).set('X-Tenant-Id', t.tenant.id).set('X-Impersonate-Tenant-Id', t.tenant.id),
      ]) {
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('TOTP_ENROLLMENT_REQUIRED');
      }
      expect((await api().post('/api/superadmin/me/totp/setup').set('Authorization', `Bearer ${token}`)).status).toBe(200);
    });

    it('profesional borrado tras emitir su token: 401 en checkRole y en el socket', async () => {
      const { user, pin } = await makeUser(t.tenant.id, 'nurse');
      const token = await sessionFor(t.tenant, t.password, user.operatorId, pin);
      await prisma.user.delete({ where: { id: user.id } });
      expect((await api().get('/api/documents').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`)).status).toBe(401);
      expect((await connect({ token })).error?.message).toMatch(/^AUTH_INVALID/);
    });

    it('SuperAdmin con la contraseña pendiente de cambio (ADR-0018: administra los departamentos): 403 en el departamento y en la administración global', async () => {
      const def = await prisma.tenant.findUnique({ where: { slug: 'departamento-it' } }) ?? (await makeTenant({ slug: 'departamento-it' })).tenant;
      const pwd = 'clave-departamento-93';
      await prisma.tenant.update({ where: { id: def.id }, data: { password: await bcrypt.hash(pwd, 4), mustChangeSecret: false } });
      const { user, pin } = await makeUser(def.id, 'IT');
      const token = await sessionFor(def, pwd, user.operatorId, pin);
      await prisma.superAdmin.update({ where: { id: user.id }, data: { mustChangeSecret: true } });
      const docs = await api().get('/api/documents').set('X-Tenant-Id', def.id).set('Authorization', `Bearer ${token}`);
      const global = await api().get('/api/tenants').set('Authorization', `Bearer ${token}`);
      expect([docs.body.code, global.body.code]).toEqual([MUST_CHANGE_SECRET_CODE, MUST_CHANGE_SECRET_CODE]);
    });
  });
});
