import { z } from 'zod';

/**
 * AUDITORIA CFG-3: validación al arrancar de las variables de entorno OPCIONALES del backend.
 *
 * Antes, un valor mal escrito se convertía en silencio en el valor por defecto (p. ej. ADMIN_2FA_REQUIRED=True
 * dejaba el 2FA desactivado, RETENTION_YEARS=cinco aplicaba 5 años). Ahora el backend no arranca y dice qué
 * variable está mal. Una variable vacía o ausente equivale a "usar el valor por defecto" (docker-compose.yml las
 * define siempre, aunque sea vacías). Los secretos obligatorios los comprueba config.ts aparte.
 *
 * Las variables se siguen leyendo donde se usan; centralizar su lectura queda para la fase 11 del plan.
 */

const optional = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? undefined : typeof v === 'string' ? v.trim() : v), schema.optional());

const bool = optional(z.enum(['true', 'false'], { message: 'use true o false (en minúsculas)' }));
const positiveInt = (min = 1, max = Number.MAX_SAFE_INTEGER) =>
  optional(z.string().superRefine((v, ctx) => {
    if (!/^\d+$/.test(v)) ctx.addIssue({ code: 'custom', message: 'debe ser un número entero' });
    else if (Number(v) < min || Number(v) > max) ctx.addIssue({ code: 'custom', message: `debe estar entre ${min} y ${max}` });
  }));
const httpUrl = optional(z.string().regex(/^https?:\/\/[A-Za-z0-9.-]+(:\d+)?(\/.*)?$/, 'debe ser una URL http(s)://host[:puerto]'));

const timeZone = optional(z.string().refine(tz => {
  try {
    new Intl.DateTimeFormat('es-ES', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, 'no es una zona horaria IANA válida (p. ej. Europe/Madrid)'));

export const envSchema = z.object({
  PORT: positiveInt(1, 65535),
  PYTHON_ENGINE_URL: httpUrl,
  // Conservación y documentos
  RETENTION_YEARS: positiveInt(1, 100),
  DISPLAY_TIMEZONE: timeZone,
  LOCK_TIMEOUT_MINUTES: positiveInt(1, 24 * 60),
  PDF_TEXT_TIMEOUT_MS: positiveInt(1000, 600_000),
  PDF_TEXT_MAX_PAGES: positiveInt(1, 1000),
  PADES_RENEW_BEFORE_DAYS: positiveInt(1, 3650),
  // Sesiones y límites
  DEVICE_TOKEN_TTL: optional(z.string().regex(/^\d+(ms|s|m|h|d|w|y)?$/, 'use un número con unidad: 30d, 12h, 90m…')),
  LOGIN_RATE_LIMIT_MAX: positiveInt(),
  SUPERADMIN_LOGIN_RATE_LIMIT_MAX: positiveInt(),
  TELEMETRY_RATE_LIMIT_MAX: positiveInt(),
  VERIFY_RATE_LIMIT_MAX: positiveInt(),
  API_V1_RATE_LIMIT_PER_MINUTE: positiveInt(),
  LICENSE_CHECK_INTERVAL_MS: positiveInt(1000),
  BIOMETRIC_KEY_GRACE_HOURS: positiveInt(0),
  // Interruptores
  ADMIN_2FA_REQUIRED: bool,
  WEBHOOK_ALLOW_HTTP: bool,
  SIEM_INCLUDE_DESCRIPTION: bool,
  BIOMETRIC_SERVER_KEY: bool,
  STANDALONE_MODE: bool,
  IS_DOCKER: bool,
  // Valores enumerados
  TSA_POLICY: optional(z.enum(['strict', 'fallback'], { message: 'use strict o fallback' })),
  SIEM_SYSLOG_PROTOCOL: optional(z.enum(['udp', 'tcp'], { message: 'use udp o tcp' })),
  SIEM_SYSLOG_PORT: positiveInt(1, 65535),
  LOG_LEVEL: optional(z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'], { message: 'use fatal, error, warn, info, debug, trace o silent' })),
});

/** Errores de configuración, uno por variable ("NOMBRE: motivo"). Lista vacía si todo es válido. */
export function validateEnv(env: NodeJS.ProcessEnv): string[] {
  const result = envSchema.safeParse(env);
  if (result.success) return [];
  return result.error.issues.map(issue => `${issue.path.join('.')}=${JSON.stringify(env[String(issue.path[0])] ?? '')}: ${issue.message}`);
}
