// Antes de leer LOG_LEVEL: este módulo puede evaluarse antes que config.ts (las importaciones se elevan)
import dotenv from 'dotenv';
import pino, { DestinationStream, Logger, LoggerOptions } from 'pino';
import { requestContext } from './request-context';
import { config, configFrom } from '../config-schema';

dotenv.config({ quiet: true });

/**
 * Logger único del backend (B6). Todo `console.*` de `src/` pasa por aquí, salvo los scripts de línea
 * de comandos que deben imprimir al usuario (credenciales iniciales del seed).
 *
 * - Nivel por `LOG_LEVEL` (trace|debug|info|warn|error|fatal|silent). Por defecto `info`; en tests, `silent`.
 * - JSON en producción (una línea por evento, apto para `docker logs` y recolectores); legible en
 *   desarrollo si `pino-pretty` está instalado.
 * - Cada línea emitida durante una petición HTTP lleva su `requestId` (la cabecera `X-Request-Id`).
 * - Redacción de datos personales y secretos antes de serializar: claves sensibles (contraseñas, PIN,
 *   tokens, cabeceras de autenticación, vectores biométricos, metadatos del paciente) y patrones en
 *   cualquier texto (DNI/NIE, NHC, rutas de `uploads/`, metadatos del paciente en JSON).
 */

export const REDACTED = '[REDACTED]';

/** Claves cuyo valor nunca se escribe (comparación sin distinguir mayúsculas, ignorando `-` y `_`). */
const SENSITIVE_KEYS = new Set([
  'password', 'currentpassword', 'newpassword', 'passwordhash', 'passphrase',
  'pin', 'currentpin', 'newpin', 'pinhash',
  'token', 'accesstoken', 'refreshtoken', 'devicetoken', 'xdevicetoken', 'xlocalagenttoken', 'agentkey',
  'authorization', 'cookie', 'setcookie', 'secret', 'jwtsecret', 'apikey', 'xengineapikey', 'engineapikey',
  'privatekey', 'p12', 'p12password', 'encryptedvector', 'biometricdata', 'signatureimage',
  // Datos del paciente (extractedMetadata y sus campos)
  'extractedmetadata', 'patientname', 'patient', 'dni', 'nie', 'nif', 'nhc', 'apellido1', 'apellido2', 'nombre',
]);

const normalizeKey = (key: string) => key.toLowerCase().replace(/[-_]/g, '');
export const isSensitiveKey = (key: string): boolean => {
  const k = normalizeKey(key);
  return SENSITIVE_KEYS.has(k) || k.endsWith('password') || k.endsWith('secret') || k.endsWith('token');
};

// Fuera de una palabra alfanumérica (el `_` de los metadatos concatenados cuenta como separador)
const NOT_ALNUM_BEFORE = '(?<![A-Za-z0-9])';
const NOT_ALNUM_AFTER = '(?![A-Za-z0-9])';
const TEXT_PATTERNS: Array<[RegExp, string]> = [
  // Metadatos del paciente serializados: {"DNI":"…","NOMBRE":"…","raw":"…"}
  [/("(?:DNI|NIE|NIF|NHC|APELLIDO1|APELLIDO2|NOMBRE|raw)"\s*:\s*)"[^"]*"/gi, `$1"${REDACTED}"`],
  // Rutas dentro de uploads/ (contienen el departamento y, en PDF antiguos, datos del paciente)
  [/(?:[A-Za-z]:)?[^\s'"`()]*?uploads[\\/][^\s'"`()]*/g, `uploads/${REDACTED}`],
  // Cadena concatenada de metadatos (12345678Z_MARTINEZ_SANCHEZ_NHC123): se oculta entera
  [/[A-Za-zÀ-ÿ0-9]+(?:_[A-Za-zÀ-ÿ0-9]+)*_NHC\d+/g, REDACTED],
  // DNI (8 dígitos + letra) y NIE (X/Y/Z + 7 dígitos + letra)
  [new RegExp(`${NOT_ALNUM_BEFORE}\\d{8}[A-Za-z]${NOT_ALNUM_AFTER}`, 'g'), '[DNI]'],
  [new RegExp(`${NOT_ALNUM_BEFORE}[XYZxyz]\\d{7}[A-Za-z]${NOT_ALNUM_AFTER}`, 'g'), '[DNI]'],
  // NHC suelto
  [new RegExp(`${NOT_ALNUM_BEFORE}NHC[\\s:]*\\d+`, 'gi'), 'NHC[REDACTED]'],
  // Bearer tokens que acaben dentro de un texto
  [/(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/g, `$1${REDACTED}`],
];

export function redactText(text: string): string {
  return TEXT_PATTERNS.reduce((acc, [re, replacement]) => acc.replace(re, replacement), text);
}

const MAX_DEPTH = 8;

/** Copia redactada de cualquier valor (los errores se convierten en objetos planos con su traza). */
export function redact(value: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (typeof value === 'string') return redactText(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  if (depth >= MAX_DEPTH) return '[Object]';
  seen.add(value);

  if (Buffer.isBuffer(value)) return `[Buffer ${value.length} bytes]`;
  if (value instanceof Date) return value;
  if (Array.isArray(value)) return value.map(v => redact(v, depth + 1, seen));

  if (value instanceof Error) {
    const err = value as Error & { code?: unknown; statusCode?: unknown; cause?: unknown };
    const out: Record<string, unknown> = { type: err.name, message: redactText(err.message) };
    if (err.stack) out.stack = redactText(err.stack);
    if (err.code !== undefined) out.code = err.code;
    if (err.statusCode !== undefined) out.statusCode = err.statusCode;
    if (err.cause !== undefined) out.cause = redact(err.cause, depth + 1, seen);
    return out;
  }

  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    out[key] = isSensitiveKey(key) && v !== undefined && v !== null ? REDACTED : redact(v, depth + 1, seen);
  }
  return out;
}

const LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'];

export function resolveLogLevel(env?: NodeJS.ProcessEnv): string {
  const cfg = env ? configFrom(env) : config;
  const level = cfg.logLevelRaw?.trim().toLowerCase();
  if (level && LEVELS.includes(level)) return level;
  return cfg.nodeEnv === 'test' ? 'silent' : 'info';
}

/** Salida legible para desarrollo (pino-pretty es dependencia de desarrollo: puede no estar instalado). */
function prettyStream(): DestinationStream | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- carga opcional
    const pretty = require('pino-pretty') as (opts: Record<string, unknown>) => DestinationStream;
    // Síncrono: un process.exit() justo después de un error fatal no pierde la línea
    return pretty({ colorize: true, translateTime: 'SYS:standard', sync: true });
  } catch {
    return undefined;
  }
}

/** Opciones comunes: redacción en el propio proceso (antes de cualquier transporte) y `requestId`. */
export function loggerOptions(level: string): LoggerOptions {
  return {
    level,
    base: undefined, // sin pid/hostname: no aportan en un contenedor
    timestamp: pino.stdTimeFunctions.isoTime,
    mixin() {
      const requestId = requestContext.getStore()?.requestId;
      return requestId ? { requestId } : {};
    },
    formatters: {
      level: (label) => ({ level: label }),
      log: (obj) => redact(obj) as Record<string, unknown>,
    },
    hooks: {
      // El mensaje y sus argumentos de formato también se redactan
      logMethod(args, method) {
        const [first, ...rest] = args as unknown[];
        // logger.error(err): pino tomaría err.message como mensaje sin pasar por la redacción
        const normalized = first instanceof Error
          ? [{ err: first }, ...(typeof rest[0] === 'string' ? rest : [first.message, ...rest])]
          : args as unknown[];
        method.apply(this, normalized.map(a => (typeof a === 'string' ? redactText(a) : a)) as Parameters<typeof method>);
      },
    },
  };
}

/** Crea un logger; `destination` permite a los tests capturar las líneas ya redactadas. */
export function createLogger(options: { level?: string; destination?: DestinationStream } = {}): Logger {
  const level = options.level ?? resolveLogLevel();
  const base = loggerOptions(level);
  if (options.destination) return pino(base, options.destination);

  const wantsPretty = !config.isProduction && config.nodeEnv !== 'test' && level !== 'silent';
  const pretty = wantsPretty ? prettyStream() : undefined;
  // Sin transporte en hilo aparte: la salida por defecto (stdout) es síncrona
  return pretty ? pino(base, pretty) : pino(base);
}

export const logger = createLogger();
