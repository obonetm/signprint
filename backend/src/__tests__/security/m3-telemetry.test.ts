import '../test-db';
import { removeTestDb } from '../test-db';
import { api, deviceTokenFor, makeTenant, makeUser, prisma, sessionFor } from '../helpers';
import { logger } from '../../lib/logger';

const entry = (i = 0, extra: Record<string, unknown> = {}) => ({
  level: 'INFO', context: 'Test', message: `log ${i}`, timestamp: new Date().toISOString(), deviceId: 'tablet-1', ...extra,
});

/** Regresión de M3 / PoC P15: telemetría autenticada, acotada y sin campos arbitrarios en el log. */
describe('M3 · telemetría', () => {
  let a: Awaited<ReturnType<typeof makeTenant>>; let b: Awaited<ReturnType<typeof makeTenant>>;
  let deviceA: string; let deviceB: string; let sessionA: string;

  beforeAll(async () => {
    a = await makeTenant(); b = await makeTenant();
    await makeUser(a.tenant.id, 'nurse', { operatorId: 'A-ENF', pin: '1111' });
    deviceA = await deviceTokenFor(a.tenant.slug, a.password);
    deviceB = await deviceTokenFor(b.tenant.slug, b.password);
    sessionA = await sessionFor(a.tenant, a.password, 'A-ENF', '1111');
  });
  afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });
  afterEach(() => jest.restoreAllMocks());

  const post = (body: unknown) => api().post('/api/telemetry').set('X-Tenant-Id', a.tenant.id).send(body as object);

  it('sin token de dispositivo ni sesión → 401 (antes bastaba con X-Tenant-Id)', async () => {
    const res = await post([entry()]);
    expect(res.status).toBe(401);
  });

  it('con el token de dispositivo de OTRO departamento → 401', async () => {
    const res = await post([entry()]).set('X-Device-Token', deviceB);
    expect(res.status).toBe(401);
  });

  it('acepta token de dispositivo o sesión del departamento', async () => {
    expect((await post([entry()]).set('X-Device-Token', deviceA)).status).toBe(200);
    expect((await post([entry()]).set('Authorization', `Bearer ${sessionA}`)).status).toBe(200);
  });

  it('100 entradas se aceptan; 101 → 413', async () => {
    const ok = await post(Array.from({ length: 100 }, (_, i) => entry(i))).set('X-Device-Token', deviceA);
    expect(ok.status).toBe(200);
    const res = await post(Array.from({ length: 101 }, (_, i) => entry(i))).set('X-Device-Token', deviceA);
    expect(res.status).toBe(413);
  });

  it('una entrada de más de 2 KB → 413', async () => {
    const res = await post([entry(0, { message: 'x'.repeat(2100) })]).set('X-Device-Token', deviceA);
    expect(res.status).toBe(413);
  });

  it('solo registra campos conocidos, con el mensaje recortado y en una línea', async () => {
    const spy = jest.spyOn(logger, 'info').mockImplementation(() => undefined as never);
    const res = await post([entry(0, {
      message: 'línea 1\n{"level":"ERROR","msg":"falsa"}' + 'y'.repeat(1000),
      payload: { pin: '1234' }, extra: 'inyectado', context: { nested: true },
    })]).set('X-Device-Token', deviceA);
    expect(res.status).toBe(200);

    const [obj, msg] = spy.mock.calls[0] as unknown as [{ clientLog: Record<string, unknown> }, string];
    expect(Object.keys(obj.clientLog).sort()).toEqual(['authKind', 'context', 'deviceId', 'level', 'tenantId', 'timestamp']);
    expect(obj.clientLog.context).toBeUndefined();
    expect(obj.clientLog.tenantId).toBe(a.tenant.id);
    expect(msg).not.toMatch(/\n/);
    expect(msg.length).toBeLessThanOrEqual(500);
    expect(JSON.stringify(spy.mock.calls)).not.toMatch(/inyectado|1234/);
  });
});
