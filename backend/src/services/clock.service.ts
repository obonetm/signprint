import dgram from 'dgram';
import net from 'net';
import { config } from '../config-schema';
import { logger } from '../lib/logger';

/**
 * T-03.6: control de deriva del reloj. Compara el reloj del servidor con los NTP del hospital (`NTP_SERVERS`) mediante
 * un cliente SNTP mínimo (RFC 4330, UDP 123) hecho con `dgram`: no hay dependencias nuevas ni criptografía.
 *
 * Por qué importa (ver docs/IT_DEPLOYMENT_GUIDE.md): un reloj desviado NO invalida el sello de tiempo de la TSA (lo
 * firma la TSA con su propio reloj), pero sí rompe la coherencia de la auditoría (marcas de tiempo del servidor),
 * la caducidad de tokens y sesiones y la comprobación de caducidad de certificados. Todos los contenedores comparten
 * el reloj del núcleo del host, así que basta con medirlo desde el backend.
 *
 * Es un AVISO, nunca una caída: `drift` degrada el estado de salud (207), pero el servicio sigue funcionando.
 * Sin `NTP_SERVERS` la comprobación queda `not_configured`, sin fallar.
 */

export type ClockStatus = 'ok' | 'drift' | 'unreachable' | 'not_configured';

export interface ClockReport {
  status: ClockStatus;
  /** Reloj del servidor menos reloj del NTP, en ms (positivo = el servidor va adelantado). null si no se midió. */
  driftMs: number | null;
  /** Servidor NTP que respondió (tal cual en `NTP_SERVERS`). null si ninguno. */
  server: string | null;
  /** Umbral aplicado (`NTP_MAX_DRIFT_MS`). */
  maxDriftMs: number;
  /** Cuándo se midió (ISO). null si no se midió. */
  checkedAt: string | null;
}

/** Tiempo máximo de espera de cada servidor NTP. Corto: la comprobación cuelga de /api/health. */
export const NTP_TIMEOUT_MS = 2_000;
/** Cuánto vale una medición correcta antes de repetirla (el healthcheck de Docker llama cada 30 s). */
export const CLOCK_CACHE_TTL_MS = 5 * 60_000;
/** Cuánto se recuerda un fallo (servidor sin respuesta): se reintenta antes, sin bombardear cada 30 s. */
export const CLOCK_FAILURE_TTL_MS = 60_000;

/** Segundos entre 1900-01-01 (época NTP) y 1970-01-01 (época Unix). */
const NTP_UNIX_OFFSET_S = 2_208_988_800;
/** Segundos entre 1900 y 2036 (RFC 4330 §3: con el bit alto a 0 la marca es de la era siguiente). */
const NTP_ERA1_OFFSET_S = 2_085_978_496;
const PACKET_LENGTH = 48;

/** Marca de tiempo NTP (32 bits de segundos + 32 de fracción) en ms Unix. */
function readTimestampMs(buf: Buffer, offset: number): number {
  const seconds = buf.readUInt32BE(offset);
  const fraction = buf.readUInt32BE(offset + 4);
  const unixSeconds = seconds >= 0x80000000 ? seconds - NTP_UNIX_OFFSET_S : seconds + NTP_ERA1_OFFSET_S;
  return unixSeconds * 1000 + (fraction / 0x1_0000_0000) * 1000;
}

function writeTimestampMs(buf: Buffer, offset: number, unixMs: number): void {
  const totalSeconds = unixMs / 1000;
  const whole = Math.floor(totalSeconds);
  buf.writeUInt32BE((whole + NTP_UNIX_OFFSET_S) >>> 0, offset);
  buf.writeUInt32BE(Math.floor((totalSeconds - whole) * 0x1_0000_0000) >>> 0, offset + 4);
}

/** Separa `host[:puerto]` (puerto 123 por defecto). */
export function parseNtpServer(entry: string): { host: string; port: number } {
  const m = /^(.*?)(?::(\d+))?$/.exec(entry.trim());
  return { host: m?.[1] ?? entry, port: m?.[2] ? Number(m[2]) : 123 };
}

export class SntpError extends Error {
  constructor(readonly kind: 'timeout' | 'network' | 'invalid', message: string) {
    super(message);
    this.name = 'SntpError';
  }
}

/**
 * Consulta un servidor SNTP y devuelve el desplazamiento del reloj local respecto al del servidor
 * (`local - servidor`, en ms; fórmula de RFC 4330 §5, con el retardo de red ya descontado).
 * Rechaza respuestas que no son de nuestra petición, sin sincronizar (LI=3, estrato 0 o > 15) o mal formadas.
 */
export function querySntp(entry: string, timeoutMs: number = NTP_TIMEOUT_MS): Promise<{ driftMs: number; roundTripMs: number }> {
  const { host, port } = parseNtpServer(entry);
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket(net.isIPv6(host) ? 'udp6' : 'udp4');
    let settled = false;
    const finish = (error: SntpError | null, value?: { driftMs: number; roundTripMs: number }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.close(); } catch { /* ya cerrado */ }
      if (error) reject(error); else resolve(value!);
    };
    const timer = setTimeout(() => finish(new SntpError('timeout', `Sin respuesta de ${entry} en ${timeoutMs} ms`)), timeoutMs);

    const request = Buffer.alloc(PACKET_LENGTH);
    request[0] = (0 << 6) | (4 << 3) | 3;            // LI=0, VN=4, Mode=3 (cliente)
    const t1 = Date.now();
    // La marca de transmisión sirve de identificador: el servidor la devuelve en «originate» y así se descartan
    // respuestas ajenas o falsificadas de otro origen.
    writeTimestampMs(request, 40, t1);
    const sentTransmit = request.subarray(40, 48);

    socket.on('error', err => finish(new SntpError('network', `Error de red con ${entry}: ${err.message}`)));
    socket.on('message', (msg, rinfo) => {
      const t4 = Date.now();
      if (rinfo.port !== port) return;                 // otro origen: se ignora y se sigue esperando
      if (msg.length < PACKET_LENGTH) return finish(new SntpError('invalid', `Respuesta demasiado corta de ${entry}`));
      const leap = msg[0] >> 6;
      const mode = msg[0] & 0x7;
      const stratum = msg[1];
      if (mode !== 4 && mode !== 5) return finish(new SntpError('invalid', `Respuesta de ${entry} que no es de un servidor (modo ${mode})`));
      if (!msg.subarray(24, 32).equals(sentTransmit)) return;   // no responde a nuestra petición: se ignora
      if (leap === 3 || stratum === 0 || stratum > 15) {
        return finish(new SntpError('invalid', `${entry} no está sincronizado (LI=${leap}, estrato ${stratum})`));
      }
      const t2 = readTimestampMs(msg, 32);
      const t3 = readTimestampMs(msg, 40);
      if (t2 === 0 || t3 === 0) return finish(new SntpError('invalid', `${entry} respondió sin marcas de tiempo`));
      const offset = ((t2 - t1) + (t3 - t4)) / 2;       // servidor - local
      finish(null, { driftMs: Math.round(-offset), roundTripMs: Math.max(0, (t4 - t1) - (t3 - t2)) });
    });
    socket.send(request, port, host, err => {
      if (err) finish(new SntpError('network', `No se pudo enviar a ${entry}: ${err.message}`));
    });
  });
}

// ── Comprobación con caché ──────────────────────────────────────────────────────────────────────

interface CacheEntry { key: string; expiresAt: number; report: ClockReport }
let cache: CacheEntry | null = null;
let inFlight: { key: string; promise: Promise<ClockReport> } | null = null;

/** Para los tests: olvida la última medición. */
export function resetClockCacheForTests(): void {
  cache = null;
  inFlight = null;
}

const notConfigured = (maxDriftMs: number): ClockReport =>
  ({ status: 'not_configured', driftMs: null, server: null, maxDriftMs, checkedAt: null });

async function measure(servers: string[], maxDriftMs: number): Promise<ClockReport> {
  // Todas las consultas salen a la vez (el tiempo máximo es el de un solo servidor) y se usa el primero de la lista que
  // responda: no se espera a un servidor posterior si uno anterior contesta, ni se suma el tiempo de los caídos.
  const queries = servers.map(server => querySntp(server));
  for (const q of queries) q.catch(() => undefined);           // sin «unhandled rejection» mientras se espera por orden
  const errors: string[] = [];
  for (let i = 0; i < servers.length; i++) {
    try {
      const { driftMs } = await queries[i];
      const exceeded = Math.abs(driftMs) > maxDriftMs;
      if (exceeded) {
        logger.warn({ driftMs, server: servers[i], maxDriftMs }, '[Reloj] El reloj del servidor se desvía del NTP más que el umbral: revise la sincronización del host');
      }
      return { status: exceeded ? 'drift' : 'ok', driftMs, server: servers[i], maxDriftMs, checkedAt: new Date().toISOString() };
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  logger.warn({ servers, errors }, '[Reloj] Ningún servidor NTP respondió: no se puede comprobar la deriva (¿UDP 123 de salida bloqueado?)');
  return { status: 'unreachable', driftMs: null, server: null, maxDriftMs, checkedAt: new Date().toISOString() };
}

/**
 * Estado del reloj. Se mide como mucho una vez cada `CLOCK_CACHE_TTL_MS` (un fallo, cada `CLOCK_FAILURE_TTL_MS`);
 * con `force` se ignora la caché (el script de verificación). Nunca lanza: lo que falle queda como `unreachable`.
 */
export async function checkClock(options: { force?: boolean } = {}): Promise<ClockReport> {
  const servers = config.ntpServers;
  const maxDriftMs = config.ntpMaxDriftMs;
  if (servers.length === 0) return notConfigured(maxDriftMs);

  const key = `${servers.join(',')}|${maxDriftMs}`;
  const now = Date.now();
  if (!options.force && cache && cache.key === key && cache.expiresAt > now) return cache.report;
  if (inFlight && inFlight.key === key) return inFlight.promise;      // varias peticiones a la vez comparten la consulta

  const promise = measure(servers, maxDriftMs)
    .catch((): ClockReport => ({ status: 'unreachable', driftMs: null, server: null, maxDriftMs, checkedAt: new Date().toISOString() }))
    .then(report => {
      cache = { key, report, expiresAt: Date.now() + (report.status === 'unreachable' ? CLOCK_FAILURE_TTL_MS : CLOCK_CACHE_TTL_MS) };
      return report;
    })
    .finally(() => { inFlight = null; });
  inFlight = { key, promise };
  return promise;
}
