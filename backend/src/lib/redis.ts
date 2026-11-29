import { randomUUID } from 'crypto';
import { createClient } from 'redis';
import { createAdapter } from '@socket.io/redis-adapter';
import RedisStore from 'rate-limit-redis';
import type { Server } from 'socket.io';
import type { Store } from 'express-rate-limit';
import { config } from '../config-schema';
import { logger } from './logger';

/**
 * Escalado horizontal (T-02.6, ADR-0007: perfil `ha`). Con `REDIS_URL` varias réplicas del backend comparten:
 *   - los eventos de Socket.io (`@socket.io/redis-adapter`): una tablet conectada a la réplica A recibe lo que emite B;
 *   - los contadores de los limitadores de peticiones (`rate-limit-redis`): el límite es del conjunto, no de cada réplica;
 *   - un cerrojo por trabajo (`runExclusive`): el cron y el trabajador de webhooks solo corren en una réplica a la vez.
 * Sin `REDIS_URL` (un solo backend, el caso del piloto) nada de esto se activa y todo funciona en memoria, como antes.
 *
 * Redis solo guarda estado efímero (pub/sub, contadores, cerrojos): se puede reiniciar sin perder datos. Los eventos
 * de Socket.io llevan solo id, estado y grupo del documento (sin datos de paciente). La cadena de auditoría NO usa
 * Redis: la serializa PostgreSQL (`pg_advisory_xact_lock` en `withAuditTransaction`).
 */

export type RedisClient = ReturnType<typeof createClient>;

let shared: RedisClient | null = null;

/** ¿Hay varias réplicas coordinadas por Redis? */
export const isRedisEnabled = (): boolean => !!config.redisUrl;

/** Cliente compartido (comandos, limitadores, cerrojos); se conecta la primera vez. null sin `REDIS_URL`. */
export function getRedis(): RedisClient | null {
  const url = config.redisUrl;
  if (!url) return null;
  if (!shared) {
    shared = createClient({ url });
    // Sin este manejador un fallo de red tumbaría el proceso; el cliente reintenta solo
    shared.on('error', err => logger.error({ err }, '[Redis] Error de conexión'));
    void shared.connect().catch(err => logger.error({ err }, '[Redis] No se pudo conectar'));
  }
  return shared;
}

/** Solo tests: sustituye el cliente compartido (p. ej. por uno falso en memoria). */
export function setRedisClientForTests(client: RedisClient | null): void {
  shared = client;
}

/**
 * Almacén de un limitador de peticiones: Redis si hay `REDIS_URL`; si no, undefined (memoria del proceso).
 * Con Redis caído el limitador NO bloquea (`passOnStoreError` en el limitador): una caída de Redis no debe impedir
 * el login; se registra el error. El límite por réplica deja de compartirse mientras tanto.
 */
export function sharedRateLimitStore(name: string): Store | undefined {
  const redis = getRedis();
  if (!redis) return undefined;
  return new RedisStore({
    prefix: `rl:${name}:`,
    sendCommand: (...args: string[]) => redis.sendCommand(args),
  });
}

/**
 * Conecta el adaptador de Socket.io (pub/sub) si hay `REDIS_URL`. Llamar antes de aceptar conexiones. Si Redis no responde en
 * `timeoutMs` lanza (node-redis reintenta para siempre y `connect()` no rechaza): mejor un arranque que falla con un mensaje
 * claro, y que Docker reintenta, que un servidor que nunca llega a escuchar sin decir por qué.
 */
export async function attachSocketAdapter(io: Server, timeoutMs = 15_000): Promise<boolean> {
  const url = config.redisUrl;
  if (!url) return false;
  const pub = createClient({ url });
  const sub = pub.duplicate();
  for (const c of [pub, sub]) c.on('error', err => logger.error({ err }, '[Redis] Error en el adaptador de Socket.io'));
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      Promise.all([pub.connect(), sub.connect()]),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`No se pudo conectar con Redis en ${timeoutMs} ms (REDIS_URL): compruebe que el servicio redis está en marcha`)), timeoutMs); }),
    ]);
  } catch (err) {
    for (const c of [pub, sub]) void c.disconnect().catch(() => undefined); // detiene los reintentos
    throw err;
  } finally {
    clearTimeout(timer);
  }
  io.adapter(createAdapter(pub, sub));
  logger.info('[Redis] Socket.io usa el adaptador de Redis (varias réplicas)');
  return true;
}

const RELEASE_IF_OWNER = 'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';

/**
 * Ejecuta `fn` solo si ninguna otra réplica tiene el cerrojo `name` (SET NX PX). Devuelve undefined si lo tiene otra
 * o si Redis falla: el trabajo se salta ese turno y se reintenta en el siguiente (mejor que duplicarlo). El cerrojo
 * caduca solo tras `ttlMs` (debe superar lo que tarda `fn`) y se libera al terminar. Sin `REDIS_URL` ejecuta `fn`.
 */
export async function runExclusive<T>(name: string, ttlMs: number, fn: () => Promise<T>): Promise<T | undefined> {
  const redis = getRedis();
  if (!redis) return fn();
  const key = `lock:${name}`;
  const token = randomUUID();
  try {
    const acquired = await redis.set(key, token, { NX: true, PX: ttlMs });
    if (acquired !== 'OK') return undefined;
  } catch (err) {
    logger.error({ err, lock: name }, '[Redis] No se pudo tomar el cerrojo: el trabajo se salta este turno');
    return undefined;
  }
  try {
    return await fn();
  } finally {
    await redis.eval(RELEASE_IF_OWNER, { keys: [key], arguments: [token] })
      .catch(err => logger.warn({ err, lock: name }, '[Redis] No se pudo liberar el cerrojo (caducará solo)'));
  }
}
