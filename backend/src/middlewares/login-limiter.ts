import rateLimit from 'express-rate-limit';
import { config } from '../config-schema';
import { sharedRateLimitStore } from '../lib/redis';

/** Cada limitador creado lleva su propio prefijo en Redis (T-02.6); el orden de creación es el mismo en todas las réplicas. */
let instances = 0;

/**
 * Limitador por IP para los endpoints de login. Solo cuenta las peticiones fallidas
 * (skipSuccessfulRequests), de modo que el uso normal de una tablet no lo agota.
 * Detrás del proxy la IP real sale de X-Forwarded-For (ver 'trust proxy' en app.ts).
 */
export function createLoginLimiter(options: { max?: number; windowMs?: number } = {}) {
  const max = options.max ?? config.loginRateLimitMax;
  return rateLimit({
    store: sharedRateLimitStore(`login-${instances++}`),
    passOnStoreError: true, // Redis caído no debe impedir el login (se registra el error)
    windowMs: options.windowMs ?? 15 * 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    // Solo cuentan las credenciales erróneas (401). Los 429 de una cuenta ya bloqueada no suman:
    // si no, insistir sobre una cuenta bloqueada acabaría bloqueando la IP entera.
    requestWasSuccessful: (_req, res) => res.statusCode < 400 || res.statusCode === 429,
    message: { error: 'Demasiados intentos de inicio de sesión desde esta dirección. Inténtelo más tarde.' },
  });
}
