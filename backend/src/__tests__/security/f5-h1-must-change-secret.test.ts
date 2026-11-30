import '../test-db';
import http from 'http';
import bcrypt from 'bcryptjs';
import { AddressInfo } from 'net';
import { Server } from 'socket.io';
import { io as connectClient, Socket as ClientSocket } from 'socket.io-client';
import { removeTestDb } from '../test-db';
import { api, deviceTokenFor, makeTenant, makeUser, prisma, sessionFor } from '../helpers';
import appPrisma from '../../lib/prisma';
import { seedInitialData } from '../../seed/initial-data';
import { registerSocketHandlers } from '../../socket/socket-auth';
import { DEFAULT_TENANT_SLUG, MUST_CHANGE_SECRET_CODE } from '../../constants';
import type { Test } from 'supertest';

/** Regresión de H-1 (Fase 5): el secreto inicial o asignado por otro hay que cambiarlo antes de trabajar. */
afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

const pendingChange = (res: { status: number; body: { code?: string } }) => {
  expect(res.status).toBe(403);
  expect(res.body.code).toBe(MUST_CHANGE_SECRET_CODE);
};

describe('H-1 · credenciales iniciales del seed', () => {
  it('fuera de demo, departamento e IT nacen con mustChangeSecret, y el SuperAdmin fijado por variable también', async () => {
    // T-09.1: sin SUPERADMIN_INITIAL_PASSWORD el SuperAdmin no se crea (lo crea /setup); con ella, queda pendiente de cambio
    await seedInitialData(appPrisma, { env: { SUPERADMIN_INITIAL_PASSWORD: 'fijada-en-el-env-1' } as NodeJS.ProcessEnv });
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: DEFAULT_TENANT_SLUG } });
    expect(tenant.mustChangeSecret).toBe(true);
    expect((await prisma.user.findFirstOrThrow({ where: { tenantId: tenant.id, role: 'IT' } })).mustChangeSecret).toBe(true);
    expect((await prisma.superAdmin.findFirstOrThrow()).mustChangeSecret).toBe(true);
  });
});

describe('H-1 · profesionales (PIN)', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let itToken: string;
  const as = (token: string, req: Test) => req.set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'IT', { operatorId: 'IT-H1', pin: '9182' });
    itToken = await sessionFor(t.tenant, t.password, 'IT-H1', '9182');
  });

  /** Alta por IT y login del nuevo profesional (con el PIN que eligió IT). */
  const createdByIt = async (operatorId: string, pin = '5071') => {
    const res = await as(itToken, api().post('/api/users')).send({ operatorId, name: 'Nuevo', category: 'nurse', pin });
    expect(res.status).toBe(201);
    const device = await deviceTokenFor(t.tenant.slug, t.password);
    const login = await api().post('/api/users/login').set('X-Tenant-Id', t.tenant.id).set('X-Device-Token', device).send({ operatorId, pin });
    expect(login.status).toBe(200);
    return login;
  };

  it('el alta por IT marca el PIN como pendiente y el login lo indica', async () => {
    const login = await createdByIt('ENF-ALTA');
    expect(login.body.mustChangeSecret).toBe(true);
    expect((await prisma.user.findFirstOrThrow({ where: { operatorId: 'ENF-ALTA' } })).mustChangeSecret).toBe(true);
  });

  it('con el PIN pendiente, todo lo demás responde 403 MUST_CHANGE_SECRET; cerrar sesión sí se puede', async () => {
    const { body } = await createdByIt('ENF-BLOQ');
    pendingChange(await as(body.token, api().get('/api/documents')));
    pendingChange(await as(body.token, api().post('/api/documents/x/claim')).send({ tabletId: 'T' }));
    pendingChange(await as(body.token, api().get('/api/settings')));
    expect((await as(body.token, api().post('/api/users/logout'))).status).toBe(204);
  });

  it('cambio del PIN: valida el actual, la regla y que sea distinto; después el token nuevo funciona y el viejo no', async () => {
    const { body } = await createdByIt('ENF-CAMBIO', '5071');
    const change = (currentPin: string, newPin: string) => as(body.token, api().post('/api/users/me/pin')).send({ currentPin, newPin });

    expect((await change('0000', '6390')).body.code).toBe('INVALID_CURRENT_SECRET');
    expect((await change('5071', '12')).body.code).toBe('INVALID_PIN');
    expect((await change('5071', '5071')).body.code).toBe('SAME_SECRET');

    const ok = await change('5071', '6390');
    expect(ok.status).toBe(200);
    expect(ok.body.mustChangeSecret).toBe(false);
    expect((await as(ok.body.token, api().get('/api/documents'))).status).toBe(200);
    expect((await as(body.token, api().get('/api/documents'))).status).toBe(401);   // sesiones anteriores cerradas

    const user = await prisma.user.findFirstOrThrow({ where: { operatorId: 'ENF-CAMBIO' } });
    expect(user.mustChangeSecret).toBe(false);
    expect(await bcrypt.compare('6390', user.pin)).toBe(true);
    expect(await prisma.auditLog.count({ where: { tenantId: t.tenant.id, eventType: 'SECRET_CHANGED', operatorId: 'ENF-CAMBIO' } })).toBe(1);
  });

  it('el PIN restablecido por IT vuelve a quedar pendiente de cambio', async () => {
    const { user } = await makeUser(t.tenant.id, 'doctor', { operatorId: 'MED-RESET', pin: '4455' });
    expect(user.mustChangeSecret).toBe(false);
    expect((await as(itToken, api().put(`/api/users/${user.id}`)).send({ pin: '7788' })).status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).mustChangeSecret).toBe(true);
  });

  it('un IT con el PIN pendiente tampoco administra (checkRole ni administración global)', async () => {
    // Departamento por defecto (sembrado arriba): sus IT son administradores globales
    const root = await prisma.tenant.update({
      where: { slug: DEFAULT_TENANT_SLUG },
      data: { password: await bcrypt.hash('clave-root-1234', 4), mustChangeSecret: false },
    });
    await makeUser(root.id, 'IT', { operatorId: 'IT-PEND', pin: '3141' });
    const token = await sessionFor(root, 'clave-root-1234', 'IT-PEND', '3141');
    expect((await api().get('/api/global-users').set('Authorization', `Bearer ${token}`)).status).toBe(200);

    await prisma.user.updateMany({ where: { tenantId: root.id, operatorId: 'IT-PEND' }, data: { mustChangeSecret: true } });
    pendingChange(await api().post('/api/users').set('X-Tenant-Id', root.id).set('Authorization', `Bearer ${token}`)
      .send({ operatorId: 'X', name: 'X', category: 'nurse', pin: '1234' }));
    pendingChange(await api().get('/api/global-users').set('Authorization', `Bearer ${token}`));
  });

  describe('socket', () => {
    let server: http.Server; let io: Server; let url: string;
    const clients: ClientSocket[] = [];
    beforeAll(async () => {
      server = http.createServer();
      io = new Server(server);
      registerSocketHandlers(io);
      await new Promise<void>(r => server.listen(0, r));
      url = `http://localhost:${(server.address() as AddressInfo).port}`;
    });
    afterAll(async () => {
      clients.forEach(c => c.close());
      await new Promise<void>(r => io.close(() => r()));
    });

    it('con el PIN pendiente el handshake se rechaza con AUTH_MUST_CHANGE_SECRET', async () => {
      const { body } = await createdByIt('ENF-SOCKET');
      const error = await new Promise<Error | undefined>((resolve) => {
        const client = connectClient(url, { transports: ['websocket'], reconnection: false, auth: { token: body.token } });
        clients.push(client);
        client.once('connect', () => resolve(undefined));
        client.once('connect_error', resolve);
      });
      expect(error?.message).toMatch(/^AUTH_MUST_CHANGE_SECRET/);
    });
  });
});

describe('H-1 · contraseña del departamento', () => {
  it('con la contraseña pendiente el login no emite token de dispositivo; al cambiarla sí, y la antigua deja de valer', async () => {
    const t = await makeTenant({ password: 'inicial-por-it-1' });
    await prisma.tenant.update({ where: { id: t.tenant.id }, data: { mustChangeSecret: true } });

    const login = await api().post('/api/tenants/login').send({ slug: t.tenant.slug, password: 'inicial-por-it-1' });
    expect(login.status).toBe(200);
    expect(login.body.mustChangeSecret).toBe(true);
    expect(login.body.deviceToken).toBeUndefined();

    const change = (currentPassword: string, newPassword: string) =>
      api().post('/api/tenants/change-password').send({ slug: t.tenant.slug, currentPassword, newPassword });
    expect((await change('otra-cosa-123', 'nueva-clave-segura-1')).status).toBe(401);
    expect((await change('inicial-por-it-1', 'corta')).body.code).toBe('WEAK_SECRET');
    expect((await change('inicial-por-it-1', 'inicial-por-it-1')).body.code).toBe('SAME_SECRET');

    const ok = await change('inicial-por-it-1', 'nueva-clave-segura-1');
    expect(ok.status).toBe(200);
    expect(ok.body.deviceToken).toEqual(expect.any(String));
    expect(ok.body.tabletId).toMatch(/^TABLET-[0-9A-F]{10}$/);
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: t.tenant.id } })).mustChangeSecret).toBe(false);
    expect((await api().post('/api/tenants/login').send({ slug: t.tenant.slug, password: 'inicial-por-it-1' })).status).toBe(401);
  });

  it('un token de dispositivo de un departamento con la contraseña pendiente no sirve (403)', async () => {
    const t = await makeTenant();
    const device = await deviceTokenFor(t.tenant.slug, t.password);
    await prisma.tenant.update({ where: { id: t.tenant.id }, data: { mustChangeSecret: true } });
    pendingChange(await api().get('/api/users').set('X-Tenant-Id', t.tenant.id).set('X-Device-Token', device));
  });

  it('la contraseña fijada o restablecida por el SuperAdmin queda pendiente de cambio', async () => {
    const sa = await prisma.superAdmin.create({ data: { username: `sa-${Date.now()}`, name: 'SA', password: await bcrypt.hash('clave-del-superadmin', 4) } });
    const { body } = await api().post('/api/superadmin/login').send({ username: sa.username, password: 'clave-del-superadmin' });
    const created = await api().post('/api/superadmin/tenants').set('Authorization', `Bearer ${body.token}`)
      .send({ name: 'Nuevo', slug: `nuevo-${Date.now()}`, password: 'inicial-del-sa-1' });
    expect(created.status).toBe(201);
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: created.body.id } })).mustChangeSecret).toBe(true);

    await prisma.tenant.update({ where: { id: created.body.id }, data: { mustChangeSecret: false } });
    await api().put(`/api/superadmin/tenants/${created.body.id}`).set('Authorization', `Bearer ${body.token}`).send({ password: 'restablecida-1234' });
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: created.body.id } })).mustChangeSecret).toBe(true);
  });
});

describe('H-1 · SuperAdmin', () => {
  it('con la contraseña inicial solo puede cambiarla; después administra con el token nuevo', async () => {
    const username = `sa-ini-${Date.now()}`;
    await prisma.superAdmin.create({ data: { username, name: 'SA', password: await bcrypt.hash('inicial-generada', 4), mustChangeSecret: true } });
    const login = await api().post('/api/superadmin/login').send({ username, password: 'inicial-generada' });
    expect(login.status).toBe(200);
    expect(login.body.mustChangeSecret).toBe(true);
    const auth = (token: string, req: Test) => req.set('Authorization', `Bearer ${token}`);

    pendingChange(await auth(login.body.token, api().get('/api/superadmin/tenants')));
    pendingChange(await auth(login.body.token, api().get('/api/tenants')));                 // administración global

    // Impersonación de un departamento: tampoco
    const t = await makeTenant();
    pendingChange(await auth(login.body.token, api().get('/api/documents')).set('X-Tenant-Id', t.tenant.id).set('X-Impersonate-Tenant-Id', t.tenant.id));

    const change = (currentPassword: string, newPassword: string) =>
      auth(login.body.token, api().post('/api/superadmin/change-password')).send({ currentPassword, newPassword });
    expect((await change('equivocada', 'una-clave-nueva-larga')).body.code).toBe('INVALID_CURRENT_SECRET');
    expect((await change('inicial-generada', 'corta')).body.code).toBe('WEAK_SECRET');
    const ok = await change('inicial-generada', 'una-clave-nueva-larga');
    expect(ok.status).toBe(200);
    expect((await auth(ok.body.token, api().get('/api/superadmin/tenants'))).status).toBe(200);
    expect((await prisma.superAdmin.findUniqueOrThrow({ where: { username } })).mustChangeSecret).toBe(false);
  });
});
