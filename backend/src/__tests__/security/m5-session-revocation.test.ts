import '../test-db';
import http from 'http';
import { AddressInfo } from 'net';
import { Server } from 'socket.io';
import { io as connectClient, Socket as ClientSocket } from 'socket.io-client';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, prisma, sessionFor } from '../helpers';
import { registerSocketHandlers } from '../../socket/socket-auth';

/** Regresión de M5-b: el cierre de sesión y el cambio de PIN invalidan en el servidor los JWT anteriores. */
describe('M5-b · sesión revocable (tokenVersion)', () => {
  let server: http.Server; let io: Server; let url: string;
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let itToken: string;
  const clients: ClientSocket[] = [];

  const connect = (token: string) => new Promise<Error | undefined>((resolve) => {
    const client = connectClient(url, { transports: ['websocket'], reconnection: false, auth: { token } });
    clients.push(client);
    client.once('connect', () => resolve(undefined));
    client.once('connect_error', (error) => resolve(error));
  });
  const me = (token: string) => api().get('/api/settings').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`);
  const users = (token: string) => api().get('/api/users').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'IT', { operatorId: 'IT1', pin: '9999' });
    itToken = await sessionFor(t.tenant, t.password, 'IT1', '9999');

    server = http.createServer();
    io = new Server(server);
    registerSocketHandlers(io);
    await new Promise<void>(r => server.listen(0, r));
    url = `http://localhost:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    clients.forEach(c => c.close());
    await new Promise<void>(r => io.close(() => r()));
    await prisma.$disconnect(); removeTestDb();
  });

  it('POST /api/users/logout exige sesión', async () => {
    const res = await api().post('/api/users/logout').set('X-Tenant-Id', t.tenant.id);
    expect(res.status).toBe(401);
  });

  it('tras el logout el token anterior da 401 en la API, en requireDeviceOrUser y en sockets', async () => {
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF1', pin: '1111' });
    const token = await sessionFor(t.tenant, t.password, 'ENF1', '1111');
    expect((await me(token)).status).not.toBe(401);
    expect(await connect(token)).toBeUndefined();

    const out = await api().post('/api/users/logout').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`);
    expect(out.status).toBe(204);

    expect((await me(token)).status).toBe(401);
    expect((await users(token)).status).toBe(401);
    expect((await api().post('/api/users/logout').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`)).status).toBe(401);
    expect((await connect(token))?.message).toMatch(/^AUTH_INVALID/);

    // Un login nuevo vuelve a funcionar
    const fresh = await sessionFor(t.tenant, t.password, 'ENF1', '1111');
    expect((await me(fresh)).status).not.toBe(401);
    expect(await connect(fresh)).toBeUndefined();
  });

  it('cambiar el PIN invalida el token anterior (401) también en sockets', async () => {
    const { user } = await makeUser(t.tenant.id, 'doctor', { operatorId: 'DOC1', pin: '2222' });
    const token = await sessionFor(t.tenant, t.password, 'DOC1', '2222');
    expect((await me(token)).status).not.toBe(401);

    const upd = await api().put(`/api/users/${user.id}`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${itToken}`).send({ pin: '3333' });
    expect(upd.status).toBe(200);

    expect((await me(token)).status).toBe(401);
    expect((await connect(token))?.message).toMatch(/^AUTH_INVALID/);
    expect((await me(await sessionFor(t.tenant, t.password, 'DOC1', '3333'))).status).not.toBe(401);
  });

  it('editar otros datos (nombre) NO cierra la sesión', async () => {
    const { user } = await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF2', pin: '4444' });
    const token = await sessionFor(t.tenant, t.password, 'ENF2', '4444');
    await api().put(`/api/users/${user.id}`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${itToken}`).send({ name: 'Otro nombre' });
    expect((await me(token)).status).not.toBe(401);
  });

  it('el logout de un profesional no afecta a los demás', async () => {
    expect((await me(itToken)).status).not.toBe(401);
  });
});
