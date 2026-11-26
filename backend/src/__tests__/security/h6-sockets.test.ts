import '../test-db';
import http from 'http';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { AddressInfo } from 'net';
import { Server } from 'socket.io';
import { io as connectClient, Socket as ClientSocket } from 'socket.io-client';
import { removeTestDb } from '../test-db';
import { deviceTokenFor, makeTenant, makeUser, prisma, sessionFor } from '../helpers';
import { registerSocketHandlers } from '../../socket/socket-auth';
import { SocketService } from '../../services/socket.service';
import { tenantRoom } from '../../constants';

const OPTS = { issuer: 'clinical-print-sign-auth', audience: 'clinical-print-sign-tablet' } as const;
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Regresión de H6 / PoC P11 y S1: sockets autenticados, sala exacta y aislada por departamento. */
describe('H6 · Socket.io', () => {
  let server: http.Server; let io: Server; let url: string;
  let a: Awaited<ReturnType<typeof makeTenant>>; let b: Awaited<ReturnType<typeof makeTenant>>;
  let tokenA: string; let tokenB: string;
  const clients: ClientSocket[] = [];

  /** Intenta conectar; resuelve con el cliente y el error (si lo hubo) */
  const connect = (opts: Record<string, unknown>) => new Promise<{ client: ClientSocket; error?: Error }>((resolve) => {
    const client = connectClient(url, { transports: ['websocket'], reconnection: false, ...opts });
    clients.push(client);
    client.once('connect', () => resolve({ client }));
    client.once('connect_error', (error) => resolve({ client, error }));
  });

  beforeAll(async () => {
    a = await makeTenant(); b = await makeTenant();
    await makeUser(a.tenant.id, 'nurse', { operatorId: 'A-ENF', pin: '1111' });
    await makeUser(b.tenant.id, 'nurse', { operatorId: 'B-ENF', pin: '2222' });
    tokenA = await sessionFor(a.tenant, a.password, 'A-ENF', '1111');
    tokenB = await sessionFor(b.tenant, b.password, 'B-ENF', '2222');

    server = http.createServer();
    io = new Server(server);
    registerSocketHandlers(io);
    SocketService.init(io);
    await new Promise<void>(r => server.listen(0, r));
    url = `http://localhost:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    clients.forEach(c => c.close());
    await new Promise<void>(r => io.close(() => r()));
    await prisma.$disconnect(); removeTestDb();
  });

  it('S1/P11: un socket anónimo con ?tenantId= (como antes) es rechazado', async () => {
    const { error } = await connect({ query: { tenantId: b.tenant.id } });
    expect(error?.message).toMatch(/^AUTH_REQUIRED/);
  });

  it.each([
    ['token basura', () => ({ auth: { token: 'no-es-un-jwt' } })],
    ['token de otra firma', () => ({ auth: { token: jwt.sign({ userId: 'x', tenantId: 'y' }, 'otra-clave', OPTS) } })],
    ['token caducado', () => ({ auth: { token: jwt.sign({ userId: 'x', tenantId: a.tenant.id }, process.env.JWT_SECRET!, { ...OPTS, expiresIn: -10 }) } })],
  ])('rechaza %s', async (_n, build) => {
    const { error } = await connect(build());
    expect(error?.message).toMatch(/^AUTH_/);
  });

  it('un token de dispositivo (login de departamento) no sirve como sesión', async () => {
    const device = await deviceTokenFor(a.tenant.slug, a.password);
    const { error } = await connect({ auth: { token: device } });
    expect(error?.message).toMatch(/^AUTH_/);
  });

  it('un token válido NO permite declarar otro departamento', async () => {
    const { error } = await connect({ auth: { token: tokenA, tenantId: b.tenant.id } });
    expect(error?.message).toMatch(/^AUTH_FORBIDDEN/);
  });

  it('con sesión válida conecta y se suscribe a la sala EXACTA del departamento (sin espacio final)', async () => {
    const { client, error } = await connect({ auth: { token: tokenA, tenantId: a.tenant.id } });
    expect(error).toBeUndefined();
    expect(client.connected).toBe(true);
    const rooms = io.sockets.adapter.rooms;
    expect(rooms.has(tenantRoom(a.tenant.id))).toBe(true);
    expect(rooms.has(`tenant:${a.tenant.id} `)).toBe(false);   // el error original: sala con espacio al final
  });

  it('los eventos del departamento LLEGAN a sus clientes (antes no llegaba ninguno) y no cruzan a otro', async () => {
    const { client: clientA } = await connect({ auth: { token: tokenA } });
    const { client: clientB } = await connect({ auth: { token: tokenB } });
    const receivedA: unknown[] = []; const receivedB: unknown[] = [];
    clientA.on('document:new', p => receivedA.push(p));
    clientB.on('document:new', p => receivedB.push(p));

    SocketService.emitToTenant(a.tenant.id, 'document:new', { id: 'doc-de-A' });
    await wait(300);

    expect(receivedA).toEqual([{ id: 'doc-de-A' }]);
    expect(receivedB).toEqual([]);
  });

  it('un SuperAdmin entra solo en la sala del departamento que impersona', async () => {
    const sa = await prisma.superAdmin.create({ data: { username: 'sa-h6', name: 'Root', password: await bcrypt.hash('x', 4) } });
    const saToken = jwt.sign({ userId: sa.id, role: 'SUPERADMIN', name: 'Root' }, process.env.SUPERADMIN_JWT_SECRET!, { ...OPTS, expiresIn: '1h' });

    expect((await connect({ auth: { token: saToken } })).error?.message).toMatch(/^AUTH_/);   // sin impersonar no entra

    const { client, error } = await connect({ auth: { token: saToken, impersonateTenantId: b.tenant.id } });
    expect(error).toBeUndefined();
    const got: unknown[] = []; client.on('document:updated', p => got.push(p));
    SocketService.emitToTenant(a.tenant.id, 'document:updated', { id: 'de-A' });
    SocketService.emitToTenant(b.tenant.id, 'document:updated', { id: 'de-B' });
    await wait(300);
    expect(got).toEqual([{ id: 'de-B' }]);
  });

  it('se rechaza si el usuario fue eliminado o el departamento desactivado', async () => {
    const t = await makeTenant();
    const u = await makeUser(t.tenant.id, 'nurse', { operatorId: 'TMP', pin: '5555' });
    const token = await sessionFor(t.tenant, t.password, 'TMP', '5555');
    expect((await connect({ auth: { token } })).error).toBeUndefined();

    await prisma.tenant.update({ where: { id: t.tenant.id }, data: { isActive: false } });
    expect((await connect({ auth: { token } })).error?.message).toMatch(/^AUTH_INVALID/);
    await prisma.tenant.update({ where: { id: t.tenant.id }, data: { isActive: true } });

    await prisma.user.delete({ where: { id: u.user.id } });
    expect((await connect({ auth: { token } })).error?.message).toMatch(/^AUTH_INVALID/);
  });

  it('la conexión se cierra cuando caduca el token', async () => {
    const user = await prisma.user.findFirstOrThrow({ where: { operatorId: 'A-ENF' } });
    const shortLived = jwt.sign({ userId: user.id, role: 'nurse', tenantId: a.tenant.id, tv: user.tokenVersion }, process.env.JWT_SECRET!, { ...OPTS, expiresIn: 1 });
    const { client, error } = await connect({ auth: { token: shortLived } });
    expect(error).toBeUndefined();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no se desconectó al caducar')), 4000);
      client.once('disconnect', () => { clearTimeout(timer); resolve(); });
    });
  });
});
