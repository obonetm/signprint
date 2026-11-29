import '../test-db';
import dgram from 'dgram';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, prisma, sessionFor } from '../helpers';
import { validateEnv, configFrom, splitNtpServers } from '../../config-schema';
import {
  CLOCK_CACHE_TTL_MS, NTP_TIMEOUT_MS, SntpError, checkClock, parseNtpServer, querySntp, resetClockCacheForTests,
} from '../../services/clock.service';

// Motor inaccesible y rápido de descartar (conexión rechazada), como en el test de salud
process.env.PYTHON_ENGINE_URL = 'http://127.0.0.1:9';

/** T-03.6: control de reloj. Ningún test sale a la red: el «NTP» es un servidor UDP simulado en 127.0.0.1. */

const NTP_UNIX_OFFSET_S = 2_208_988_800;

function writeNtp(buf: Buffer, offset: number, unixMs: number) {
  const s = unixMs / 1000;
  const whole = Math.floor(s);
  buf.writeUInt32BE((whole + NTP_UNIX_OFFSET_S) >>> 0, offset);
  buf.writeUInt32BE(Math.floor((s - whole) * 0x1_0000_0000) >>> 0, offset + 4);
}

interface FakeNtp {
  /** Dirección `127.0.0.1:puerto` para `NTP_SERVERS` */
  address: string;
  requests: () => number;
  close: () => Promise<void>;
}

/**
 * Servidor SNTP simulado. `skewMs`: cuánto va su reloj por delante del real (negativo = atrasado).
 * `mode`: normal · silent (no responde) · unsynchronized (estrato 0, kiss-o'-death) · wrongOriginate (responde a otra petición).
 */
async function fakeNtp(opts: { skewMs?: number; mode?: 'normal' | 'silent' | 'unsynchronized' | 'wrongOriginate' } = {}): Promise<FakeNtp> {
  const { skewMs = 0, mode = 'normal' } = opts;
  const socket = dgram.createSocket('udp4');
  let count = 0;
  socket.on('message', (msg, rinfo) => {
    count++;
    if (mode === 'silent') return;
    const reply = Buffer.alloc(48);
    const now = Date.now() + skewMs;
    reply[0] = (0 << 6) | (4 << 3) | 4;                          // LI=0, VN=4, Mode=4 (servidor)
    reply[1] = mode === 'unsynchronized' ? 0 : 2;                // estrato
    if (mode === 'wrongOriginate') reply.fill(0xab, 24, 32); else msg.copy(reply, 24, 40, 48);   // originate = transmit del cliente
    writeNtp(reply, 32, now);                                    // recepción
    writeNtp(reply, 40, now);                                    // transmisión
    socket.send(reply, rinfo.port, rinfo.address);
  });
  await new Promise<void>(resolve => socket.bind(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  return {
    address: `127.0.0.1:${port}`,
    requests: () => count,
    close: () => new Promise<void>(resolve => socket.close(() => resolve())),
  };
}

const servers: FakeNtp[] = [];
const start = async (opts?: Parameters<typeof fakeNtp>[0]) => { const s = await fakeNtp(opts); servers.push(s); return s; };

const saved = { servers: process.env.NTP_SERVERS, max: process.env.NTP_MAX_DRIFT_MS };
beforeEach(() => {
  resetClockCacheForTests();
  delete process.env.NTP_SERVERS;
  delete process.env.NTP_MAX_DRIFT_MS;
});
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});
afterAll(async () => {
  if (saved.servers === undefined) delete process.env.NTP_SERVERS; else process.env.NTP_SERVERS = saved.servers;
  if (saved.max === undefined) delete process.env.NTP_MAX_DRIFT_MS; else process.env.NTP_MAX_DRIFT_MS = saved.max;
  await prisma.$disconnect(); removeTestDb();
});

describe('T-03.6 · cliente SNTP (querySntp)', () => {
  it('servidor con la hora correcta: deriva casi nula', async () => {
    const ntp = await start();
    const r = await querySntp(ntp.address, 1000);
    expect(Math.abs(r.driftMs)).toBeLessThan(100);
    expect(r.roundTripMs).toBeLessThan(1000);
  });

  it('el signo es «reloj local menos reloj del NTP»: NTP 5 s adelantado → local atrasado (−5000 ms)', async () => {
    const ahead = await start({ skewMs: 5000 });
    expect(Math.abs((await querySntp(ahead.address, 1000)).driftMs + 5000)).toBeLessThan(100);
    const behind = await start({ skewMs: -2500 });
    expect(Math.abs((await querySntp(behind.address, 1000)).driftMs - 2500)).toBeLessThan(100);
  });

  it('sin respuesta: SntpError timeout', async () => {
    const ntp = await start({ mode: 'silent' });
    await expect(querySntp(ntp.address, 150)).rejects.toMatchObject({ name: 'SntpError', kind: 'timeout' });
  });

  it('servidor sin sincronizar (estrato 0): respuesta no válida', async () => {
    const ntp = await start({ mode: 'unsynchronized' });
    const error = await querySntp(ntp.address, 1000).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SntpError);
    expect((error as SntpError).kind).toBe('invalid');
  });

  it('una respuesta que no corresponde a nuestra petición (originate distinto) se ignora', async () => {
    const ntp = await start({ mode: 'wrongOriginate' });
    await expect(querySntp(ntp.address, 150)).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('puerto sin servidor: SntpError (timeout o red), nunca una excepción sin capturar', async () => {
    await expect(querySntp('127.0.0.1:9', 200)).rejects.toBeInstanceOf(SntpError);
  });

  it('parseNtpServer: puerto 123 por defecto', () => {
    expect(parseNtpServer('ntp.hospital.local')).toEqual({ host: 'ntp.hospital.local', port: 123 });
    expect(parseNtpServer('10.0.0.5:1123')).toEqual({ host: '10.0.0.5', port: 1123 });
  });
});

describe('T-03.6 · checkClock (estado, umbral y caché)', () => {
  it('no configurado: sin NTP_SERVERS no consulta nada y no falla', async () => {
    const r = await checkClock();
    expect(r).toEqual({ status: 'not_configured', driftMs: null, server: null, maxDriftMs: 1000, checkedAt: null });
  });

  it('ok: deriva dentro del umbral', async () => {
    const ntp = await start({ skewMs: 200 });
    process.env.NTP_SERVERS = ntp.address;
    const r = await checkClock();
    expect(r.status).toBe('ok');
    expect(r.server).toBe(ntp.address);
    expect(Math.abs(r.driftMs! + 200)).toBeLessThan(100);
    expect(typeof r.checkedAt).toBe('string');
  });

  it('deriva excesiva: supera NTP_MAX_DRIFT_MS → drift (aviso) con el valor y el servidor', async () => {
    const ntp = await start({ skewMs: 4000 });
    process.env.NTP_SERVERS = ntp.address;
    process.env.NTP_MAX_DRIFT_MS = '1000';
    const r = await checkClock();
    expect(r.status).toBe('drift');
    expect(r.maxDriftMs).toBe(1000);
    expect(r.server).toBe(ntp.address);
    expect(Math.abs(r.driftMs! + 4000)).toBeLessThan(100);
  });

  it('el umbral es configurable: la misma deriva es ok con un umbral mayor', async () => {
    const ntp = await start({ skewMs: 4000 });
    process.env.NTP_SERVERS = ntp.address;
    process.env.NTP_MAX_DRIFT_MS = '10000';
    expect((await checkClock()).status).toBe('ok');
  });

  it('timeout: ningún servidor responde → unreachable (no lanza) en torno al tiempo máximo', async () => {
    const ntp = await start({ mode: 'silent' });
    process.env.NTP_SERVERS = ntp.address;
    const t0 = Date.now();
    const r = await checkClock();
    expect(r).toMatchObject({ status: 'unreachable', driftMs: null, server: null });
    expect(Date.now() - t0).toBeLessThan(NTP_TIMEOUT_MS + 1500);
  });

  it('con varios servidores usa el primero de la lista que responde, y no suma los tiempos de los caídos', async () => {
    const dead = await start({ mode: 'silent' });
    const alive = await start();
    process.env.NTP_SERVERS = `${dead.address}, ${alive.address}`;
    const t0 = Date.now();
    const r = await checkClock();
    expect(r.status).toBe('ok');
    expect(r.server).toBe(alive.address);
    expect(Date.now() - t0).toBeLessThan(NTP_TIMEOUT_MS + 1500);
  });

  it('caché: una segunda comprobación no vuelve a consultar; force sí; cambiar la configuración invalida la caché', async () => {
    const ntp = await start();
    process.env.NTP_SERVERS = ntp.address;
    await checkClock();
    await checkClock();
    expect(ntp.requests()).toBe(1);
    await checkClock({ force: true });
    expect(ntp.requests()).toBe(2);
    process.env.NTP_MAX_DRIFT_MS = '500';
    await checkClock();
    expect(ntp.requests()).toBe(3);
    expect(CLOCK_CACHE_TTL_MS).toBeGreaterThan(NTP_TIMEOUT_MS);
  });

  it('peticiones simultáneas comparten una sola consulta', async () => {
    const ntp = await start();
    process.env.NTP_SERVERS = ntp.address;
    await Promise.all([checkClock(), checkClock(), checkClock()]);
    expect(ntp.requests()).toBe(1);
  });
});

describe('T-03.6 · configuración (NTP_SERVERS, NTP_MAX_DRIFT_MS)', () => {
  it('valores válidos: vacío, nombres, IPv4 y puertos', () => {
    expect(validateEnv({ NTP_SERVERS: '' })).toEqual([]);
    expect(validateEnv({ NTP_SERVERS: 'ntp1.hospital.local, 10.0.0.5:123,ntp2' , NTP_MAX_DRIFT_MS: '250' })).toEqual([]);
  });

  it('valores no válidos: URL, puerto fuera de rango, demasiados servidores, umbral no numérico o cero', () => {
    expect(validateEnv({ NTP_SERVERS: 'http://ntp.hospital.local' })).toHaveLength(1);
    expect(validateEnv({ NTP_SERVERS: 'ntp.hospital.local:70000' })).toHaveLength(1);
    expect(validateEnv({ NTP_SERVERS: 'a,b,c,d,e,f' })).toHaveLength(1);
    expect(validateEnv({ NTP_MAX_DRIFT_MS: 'mucho' })).toHaveLength(1);
    expect(validateEnv({ NTP_MAX_DRIFT_MS: '0' })).toHaveLength(1);
    expect(validateEnv({ NTP_SERVERS: 'x y' })[0]).toMatch(/NTP_SERVERS=/);
  });

  it('config: lista recortada y umbral por defecto 1000 ms', () => {
    expect(configFrom({ NTP_SERVERS: ' a.local , b.local:124 ,' }).ntpServers).toEqual(['a.local', 'b.local:124']);
    expect(configFrom({}).ntpServers).toEqual([]);
    expect(configFrom({}).ntpMaxDriftMs).toBe(1000);
    expect(configFrom({ NTP_MAX_DRIFT_MS: '2500' }).ntpMaxDriftMs).toBe(2500);
    expect(splitNtpServers(undefined)).toEqual([]);
  });
});

describe('T-03.6 · /api/health y /api/health/details', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let it_: string;
  const engineUp = () => {
    const real = global.fetch;
    return jest.spyOn(global, 'fetch').mockImplementation((url: string | URL | Request, init?: RequestInit) =>
      String(url).startsWith('http://127.0.0.1:9') ? Promise.resolve(new Response(JSON.stringify({ status: 'ok', pdf_library: 'pypdf 7.2.0 + reportlab 5.1.2' }))) : real(url, init));
  };
  const details = () => api().get('/api/health/details').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${it_}`);

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'IT', { operatorId: 'IT-CLK', pin: '1357' });
    it_ = await sessionFor(t.tenant, t.password, 'IT-CLK', '1357');
  });

  it('no configurado: 200 ok y el detalle lo dice (sin fallar)', async () => {
    const spy = engineUp();
    try {
      expect((await api().get('/api/health')).status).toBe(200);
      const res = await details();
      expect(res.status).toBe(200);
      expect(res.body.clock).toMatchObject({ status: 'not_configured', driftMs: null, server: null, maxDriftMs: 1000 });
    } finally { spy.mockRestore(); }
  });

  it('ok: el detalle muestra servidor y deriva; el estado sigue en 200', async () => {
    const ntp = await start({ skewMs: 100 });
    process.env.NTP_SERVERS = ntp.address;
    const spy = engineUp();
    try {
      const res = await details();
      expect(res.status).toBe(200);
      expect(res.body.clock).toMatchObject({ status: 'ok', server: ntp.address });
      expect(typeof res.body.clock.driftMs).toBe('number');
    } finally { spy.mockRestore(); }
  });

  it('deriva excesiva: 207 degradado (aviso, no caída: el healthcheck de Docker solo falla con 5xx); el público no recibe el motivo', async () => {
    const ntp = await start({ skewMs: 5000 });
    process.env.NTP_SERVERS = ntp.address;
    const spy = engineUp();
    try {
      const pub = await api().get('/api/health');
      expect(pub.status).toBe(207);
      expect(pub.body).toEqual({ status: 'degraded' });
      const res = await details();
      expect(res.status).toBe(207);
      expect(res.body.clock).toMatchObject({ status: 'drift', server: ntp.address, maxDriftMs: 1000 });
      expect(Math.abs(res.body.clock.driftMs + 5000)).toBeLessThan(100);
      expect(res.body.services).toEqual({ database: 'up', pythonEngine: 'up', license: 'valid' });
    } finally { spy.mockRestore(); }
  });

  it('NTP sin respuesta: se informa (unreachable) pero no degrada el estado', async () => {
    const ntp = await start({ mode: 'silent' });
    process.env.NTP_SERVERS = ntp.address;
    const spy = engineUp();
    try {
      const res = await details();
      expect(res.status).toBe(200);
      expect(res.body.clock).toMatchObject({ status: 'unreachable', driftMs: null, server: null });
    } finally { spy.mockRestore(); }
  });
});
