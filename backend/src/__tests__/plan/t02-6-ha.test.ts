import '../test-db';
import { removeTestDb } from '../test-db';
import { makeTenant, prisma } from '../helpers';
import { validateEnv } from '../../config-schema';
import { getRedis, isRedisEnabled, runExclusive, setRedisClientForTests, sharedRateLimitStore, type RedisClient } from '../../lib/redis';
import { withAuditTransaction } from '../../services/audit.service';

/** T-02.6: escalado horizontal. Redis es opcional (REDIS_URL); la cadena de auditoría la serializa PostgreSQL. */

/** Cliente de Redis falso en memoria: solo SET NX PX y EVAL de «borrar si soy el dueño». */
function fakeRedis(opts: { failSet?: boolean } = {}) {
  const store = new Map<string, string>();
  const client = {
    set: jest.fn(async (key: string, value: string, o: { NX?: boolean }) => {
      if (opts.failSet) throw new Error('Redis caído');
      if (o.NX && store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    }),
    eval: jest.fn(async (_script: string, o: { keys: string[]; arguments: string[] }) => {
      if (store.get(o.keys[0]) === o.arguments[0]) { store.delete(o.keys[0]); return 1; }
      return 0;
    }),
    // rate-limit-redis carga sus scripts Lua al crear el almacén (SCRIPT LOAD): responde con un SHA falso
    sendCommand: jest.fn(async () => 'sha-falso'),
  };
  return { store, client, asRedis: client as unknown as RedisClient };
}

describe('T-02.6 · REDIS_URL (configuración)', () => {
  it('es opcional y acepta redis:// y rediss://', () => {
    expect(validateEnv({})).toEqual([]);
    expect(validateEnv({ REDIS_URL: 'redis://redis:6379' })).toEqual([]);
    expect(validateEnv({ REDIS_URL: 'rediss://redis.hospital.local:6380' })).toEqual([]);
  });

  it('rechaza otro formato y no muestra el valor (puede llevar la contraseña)', () => {
    const issues = validateEnv({ REDIS_URL: 'http://usuario:secreto@redis:6379' });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('REDIS_URL');
    expect(issues[0]).not.toContain('secreto');
  });
});

describe('T-02.6 · sin REDIS_URL todo sigue en memoria (un solo backend)', () => {
  beforeEach(() => { delete process.env.REDIS_URL; setRedisClientForTests(null); });

  it('no hay cliente ni almacén compartido y runExclusive ejecuta la función', async () => {
    expect(isRedisEnabled()).toBe(false);
    expect(getRedis()).toBeNull();
    expect(sharedRateLimitStore('x')).toBeUndefined();
    await expect(runExclusive('t', 1000, async () => 42)).resolves.toBe(42);
  });
});

describe('T-02.6 · runExclusive con Redis (cerrojo entre réplicas)', () => {
  beforeEach(() => { process.env.REDIS_URL = 'redis://prueba:6379'; });
  afterEach(() => { delete process.env.REDIS_URL; setRedisClientForTests(null); });

  it('si otra réplica tiene el cerrojo, no ejecuta y devuelve undefined; al terminar lo libera', async () => {
    const r = fakeRedis();
    setRedisClientForTests(r.asRedis);
    let release!: () => void;
    const first = runExclusive('job', 1000, () => new Promise<string>(resolve => { release = () => resolve('A'); }));
    await new Promise(resolve => setImmediate(resolve));
    const ran = jest.fn(async () => 'B');
    await expect(runExclusive('job', 1000, ran)).resolves.toBeUndefined();
    expect(ran).not.toHaveBeenCalled();
    release();
    await expect(first).resolves.toBe('A');
    expect(r.store.size).toBe(0);                                  // liberado
    await expect(runExclusive('job', 1000, ran)).resolves.toBe('B'); // y otra réplica ya puede tomarlo
  });

  it('cerrojos con nombres distintos no se bloquean entre sí', async () => {
    setRedisClientForTests(fakeRedis().asRedis);
    let release!: () => void;
    const first = runExclusive('a', 1000, () => new Promise<void>(resolve => { release = resolve; }));
    await new Promise(resolve => setImmediate(resolve));
    await expect(runExclusive('b', 1000, async () => 'ok')).resolves.toBe('ok');
    release();
    await first;
  });

  it('si Redis falla no ejecuta el trabajo (se reintenta en el siguiente turno) ni lanza', async () => {
    setRedisClientForTests(fakeRedis({ failSet: true }).asRedis);
    const ran = jest.fn(async () => 'x');
    await expect(runExclusive('job', 1000, ran)).resolves.toBeUndefined();
    expect(ran).not.toHaveBeenCalled();
  });

  it('libera el cerrojo aunque el trabajo lance, y propaga el error', async () => {
    const r = fakeRedis();
    setRedisClientForTests(r.asRedis);
    await expect(runExclusive('job', 1000, async () => { throw new Error('fallo del trabajo'); })).rejects.toThrow('fallo del trabajo');
    expect(r.store.size).toBe(0);
  });

  it('el almacén de límites existe con REDIS_URL y carga sus scripts por el cliente compartido', async () => {
    const r = fakeRedis();
    setRedisClientForTests(r.asRedis);
    expect(sharedRateLimitStore('login')).toBeDefined();
    await new Promise(resolve => setImmediate(resolve)); // deja que termine la carga de scripts (sin rechazos sueltos)
    expect(r.client.sendCommand).toHaveBeenCalled();
  });
});

describe('T-02.6 · cadena de auditoría entre procesos (pg_advisory_xact_lock)', () => {
  afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

  it('withAuditTransaction retiene el cerrojo del departamento hasta el commit: otra conexión no puede tomarlo', async () => {
    const t = await makeTenant();
    const other = await makeTenant();
    // Otra «réplica» = otra conexión directa a la BD, sin la cola en memoria del backend
    const tryLock = (tenantId: string) => prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ ok: boolean }>>`SELECT pg_try_advisory_xact_lock(hashtextextended(${tenantId}, 0)) AS ok`;
      return rows[0].ok;
    });

    let release!: () => void;
    let inside!: () => void;
    const insideTx = new Promise<void>(resolve => { inside = resolve; });
    const held = withAuditTransaction(t.tenant.id, async () => {
      inside();
      await new Promise<void>(resolve => { release = resolve; });
    });
    await insideTx;

    expect(await tryLock(t.tenant.id)).toBe(false);   // el mismo departamento: tomado
    expect(await tryLock(other.tenant.id)).toBe(true); // otro departamento: libre
    release();
    await held;
    expect(await tryLock(t.tenant.id)).toBe(true);    // tras el commit, libre
  });
});
