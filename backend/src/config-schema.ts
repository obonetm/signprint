import os from 'os';
import path from 'path';
import { z } from 'zod';

/**
 * T-00.7a: esquema y lectura de la configuración del backend. Módulo PURO (sin efectos al importarlo): no lee
 * `.env`, no escribe en el log y no termina el proceso. El arranque (dotenv, secretos por archivo, fail-fast) vive
 * en `config.ts`, que importa este módulo.
 *
 * Reglas:
 *  1. Toda variable de entorno que el backend lee se declara en `envSchema` (aunque solo sea como texto libre).
 *  2. El resto del código lee la configuración con `config` (nunca con `process.env`): un test lo vigila
 *     (`t-00-7a-config.test.ts`). Excepciones documentadas allí mismo.
 *  3. `config` lee `process.env` en cada acceso (getters), no al importar: los tests cambian variables en caliente y
 *     los valores no válidos caen al valor por defecto igual que antes de centralizar (el arranque ya los rechaza).
 *  4. Los valores por defecto están solo en `DEFAULTS`: de ahí salen el comportamiento y el `.env.example`.
 *
 * Origen: AUDITORIA CFG-3 (validación de las variables opcionales) y T-00.7a (centralización y Anexo C).
 */

// ── Validadores ─────────────────────────────────────────────────────────────────────────────────

/** Una variable vacía o ausente equivale a "usar el valor por defecto" (docker-compose.yml las define siempre). */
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

/** Máximo de servidores NTP consultables (se consultan en paralelo en cada comprobación). */
export const NTP_MAX_SERVERS = 5;
const NTP_SERVER = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::(\d{1,5}))?$/;

/** Separa NTP_SERVERS (`host[:puerto]` separados por comas); descarta los elementos vacíos. */
export const splitNtpServers = (value: string | undefined): string[] =>
  (value ?? '').split(',').map(s => s.trim()).filter(Boolean);

/** T-03.6: lista `host[:puerto]` de servidores NTP, separados por comas (IPv4 o nombre DNS; sin IPv6 literal). */
const ntpServers = optional(z.string().superRefine((v, ctx) => {
  const list = splitNtpServers(v);
  if (list.length > NTP_MAX_SERVERS) ctx.addIssue({ code: 'custom', message: `como máximo ${NTP_MAX_SERVERS} servidores` });
  for (const entry of list) {
    const m = NTP_SERVER.exec(entry);
    const port = m?.[1] === undefined ? 123 : Number(m[1]);
    if (!m || port < 1 || port > 65535) {
      ctx.addIssue({ code: 'custom', message: `«${entry}» no es host[:puerto] (use nombres o IPv4 separados por comas, p. ej. ntp1.hospital.local,10.0.0.5:123)` });
    }
  }
}));

/**
 * Variable que el backend lee pero que hoy no se valida: se declara para que el catálogo esté completo y para que
 * ningún código lea `process.env` por su cuenta. Endurecerla cambiaría el comportamiento (ver el diario de T-00.7a).
 */
const text = optional(z.string());

/** Secreto obligatorio: sin él el backend no arranca. Se valida sin recortar espacios (como hasta ahora). */
const required = (name: string, hint = '') => {
  const message = `No se ha definido ${name} en las variables de entorno (ni ${name}_FILE)${hint}.`;
  return z.string({ error: message }).min(1, message);
};

// ── Valores por defecto (única fuente) ─────────────────────────────────────────────────────────

export const TSA_POLICIES = ['strict', 'fallback'] as const;
export type TsaPolicy = (typeof TSA_POLICIES)[number];

export const DEFAULTS = {
  PORT: 3000,
  PYTHON_ENGINE_URL: 'http://localhost:8000',
  RETENTION_YEARS: 5,
  DISPLAY_TIMEZONE: 'Europe/Madrid',
  LOCK_TIMEOUT_MINUTES: 30,
  UPLOAD_DUPLICATE_WINDOW_MINUTES: 60,
  OFFLINE_SIGNATURE_MAX_HOURS: 12,
  OFFLINE_QUEUE_MAX_SIGNATURES: 20,
  PDF_TEXT_TIMEOUT_MS: 15_000,
  PDF_TEXT_MAX_PAGES: 10,
  PADES_RENEW_BEFORE_DAYS: 180,
  NTP_MAX_DRIFT_MS: 1000,
  DEVICE_TOKEN_TTL: '30d',
  LOGIN_RATE_LIMIT_MAX: 30,
  SUPERADMIN_LOGIN_RATE_LIMIT_MAX: 10,
  TELEMETRY_RATE_LIMIT_MAX: 60,
  VERIFY_RATE_LIMIT_MAX: 30,
  API_V1_RATE_LIMIT_PER_MINUTE: 120,
  LICENSE_CHECK_INTERVAL_MS: 6 * 60 * 60 * 1000,
  BIOMETRIC_KEY_GRACE_HOURS: 72,
  SIEM_SYSLOG_PORT: 514,
  SIEM_SYSLOG_PROTOCOL: 'udp',
  SIEM_APP_NAME: 'clinicsign',
  SIEM_INCLUDE_DESCRIPTION: false,
  // ADR-0002/0010: sin TSA no se entrega; el documento queda pendiente de sello. fallback solo en desarrollo y demo
  TSA_POLICY: 'strict' satisfies TsaPolicy,
  LOG_LEVEL: 'info',
  ADMIN_2FA_REQUIRED: false,
  WEBHOOK_ALLOW_HTTP: false,
} as const;

/** Valores de ejemplo del `.env.example` para variables que no tienen valor por defecto. */
export const EXAMPLE_VALUES: Readonly<Record<string, string>> = {
  PUBLIC_BASE_URL: 'https://clinicsign.hospital.local',
};

/** Variables cuyo valor nunca se escribe en un mensaje de error. */
export const SECRET_VARIABLES: ReadonlySet<string> = new Set([
  'JWT_SECRET', 'SUPERADMIN_JWT_SECRET', 'CRYPTO_SECRET', 'ENGINE_API_KEY',
  'DEFAULT_TENANT_PASSWORD', 'INITIAL_IT_PIN', 'SUPERADMIN_INITIAL_PASSWORD',
  'REDIS_URL', // puede llevar la contraseña de Redis
]);

// ── Esquema ────────────────────────────────────────────────────────────────────────────────────

export const envSchema = z.object({
  // Entorno y servidor
  NODE_ENV: text,
  PORT: positiveInt(1, 65535),
  PYTHON_ENGINE_URL: httpUrl,
  IS_DOCKER: bool,
  TRUST_PROXY: text,                  // true | false | nº de saltos | lista de IP/subredes: se interpreta en app.ts
  ALLOWED_ORIGINS: text,              // lista separada por comas
  PUBLIC_BASE_URL: text,              // la valida el instalador del agente al usarla (obligatoria en producción para él)
  VERIFY_BASE_URL: text,
  // Secretos (los obligatorios se exigen en `startupSchema`; ver `schemaFor`)
  JWT_SECRET: text,
  SUPERADMIN_JWT_SECRET: text,
  CRYPTO_SECRET: text,                // se comprueba al cifrar (utils/crypto.ts), no al arrancar
  ENGINE_API_KEY: text,               // obligatoria en producción (ver `schemaFor`)
  // Conservación y documentos
  RETENTION_YEARS: positiveInt(1, 100),
  DISPLAY_TIMEZONE: timeZone,
  LOCK_TIMEOUT_MINUTES: positiveInt(1, 24 * 60),
  UPLOAD_DUPLICATE_WINDOW_MINUTES: positiveInt(1, 30 * 24 * 60),
  OFFLINE_SIGNATURE_MAX_HOURS: positiveInt(1, 7 * 24),   // ADR-0016: antigüedad máxima de la sesión con que se firmó sin conexión
  OFFLINE_QUEUE_MAX_SIGNATURES: positiveInt(1, 200),     // T-07.2: firmas que la tablet puede guardar sin conexión
  AGENT_KEY_LEGACY_UNTIL: optional(z.string().refine(v => !Number.isNaN(Date.parse(v)), { message: 'debe ser una fecha ISO (p. ej. 2027-03-31)' })),
  PDF_TEXT_TIMEOUT_MS: positiveInt(1000, 600_000),
  PDF_TEXT_MAX_PAGES: positiveInt(1, 1000),
  PADES_RENEW_BEFORE_DAYS: positiveInt(1, 3650),
  // Control de reloj (T-03.6)
  NTP_SERVERS: ntpServers,
  NTP_MAX_DRIFT_MS: positiveInt(1, 3_600_000),
  // Sesiones y límites
  DEVICE_TOKEN_TTL: optional(z.string().regex(/^\d+(ms|s|m|h|d|w|y)?$/, 'use un número con unidad: 30d, 12h, 90m…')),
  LOGIN_RATE_LIMIT_MAX: positiveInt(),
  SUPERADMIN_LOGIN_RATE_LIMIT_MAX: positiveInt(),
  TELEMETRY_RATE_LIMIT_MAX: positiveInt(),
  VERIFY_RATE_LIMIT_MAX: positiveInt(),
  API_V1_RATE_LIMIT_PER_MINUTE: positiveInt(),
  LICENSE_CHECK_INTERVAL_MS: positiveInt(1000),
  LICENSE_PUBLIC_KEY_PATH: text,      // solo fuera de producción (job E2E del CI)
  BIOMETRIC_KEY_GRACE_HOURS: positiveInt(0),
  BIOMETRIC_KEYS_DIR: text,
  AGENT_DOWNLOADS_DIR: text,
  AGENT_CA_KEY_FILE: text,                // T-05.1: ruta de la clave de la CA de agentes (Docker secret)
  AGENT_CA_CERT_FILE: text,               // T-05.1: ruta del certificado de la CA de agentes
  FIRST_RUN_TOKEN_FILE: text,             // T-09.1: token de un solo uso de /setup (Docker secret first_run_token)
  TLS_CERT_FILE: text,                    // T-06.1: certificado TLS del servidor con su cadena (Docker secret tls_cert)
  OFFLINE_QUEUE_KEY_FILE: text,           // ADR-0016: clave privada de la cola sin conexión (Docker secret offline_queue_key)
  // Interruptores
  ADMIN_2FA_REQUIRED: bool,
  WEBHOOK_ALLOW_HTTP: bool,
  SIEM_INCLUDE_DESCRIPTION: bool,
  SEED_DEMO: text,                    // solo lo lee la siembra de datos iniciales
  // Valores enumerados
  TSA_POLICY: optional(z.enum(TSA_POLICIES, { message: 'use strict o fallback' })),
  SIEM_SYSLOG_PROTOCOL: optional(z.enum(['udp', 'tcp'], { message: 'use udp o tcp' })),
  SIEM_SYSLOG_PORT: positiveInt(1, 65535),
  LOG_LEVEL: optional(z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'], { message: 'use fatal, error, warn, info, debug, trace o silent' })),
  // Integraciones
  WEBHOOK_ALLOWED_HOSTS: text,
  SIEM_SYSLOG_HOST: text,
  SIEM_APP_NAME: text,
  CUPS_SERVER: text,                  // se valida al imprimir (print.service.ts)
  // Alta disponibilidad (T-02.6): vacía = un solo backend, todo en memoria
  REDIS_URL: optional(z.string().regex(/^rediss?:\/\/\S+$/, 'use redis://host:6379 o rediss://host:6379')),
  // Credenciales iniciales (solo la siembra)
  DEFAULT_TENANT_PASSWORD: text,
  INITIAL_IT_PIN: text,               // se valida al sembrar (4 a 8 dígitos)
  SUPERADMIN_USERNAME: text,
  SUPERADMIN_INITIAL_PASSWORD: text,
});

export type EnvName = keyof typeof envSchema.shape;

/** Variables obligatorias siempre, con la variante `NOMBRE_FILE` (Docker secrets) ya resuelta por `loadFileSecrets`. */
const startupSchema = envSchema.extend({
  JWT_SECRET: required('JWT_SECRET', '. El servidor no puede arrancar de forma segura sin una clave criptográfica'),
  SUPERADMIN_JWT_SECRET: required('SUPERADMIN_JWT_SECRET'),
});

/** En producción, además, la clave compartida con el motor PDF (cabecera X-Engine-Key). */
const productionSchema = startupSchema.extend({
  ENGINE_API_KEY: required('ENGINE_API_KEY', ' (clave compartida con el motor PDF; obligatoria en producción)'),
});

const REQUIRED_VARIABLES: ReadonlySet<string> = new Set(['JWT_SECRET', 'SUPERADMIN_JWT_SECRET', 'ENGINE_API_KEY']);

/** Esquema de arranque: el de producción exige también ENGINE_API_KEY. */
export const schemaFor = (env: NodeJS.ProcessEnv) => (env.NODE_ENV === 'production' ? productionSchema : startupSchema);

function formatIssues(schema: z.ZodType, env: NodeJS.ProcessEnv): string[] {
  const result = schema.safeParse(env);
  if (result.success) return [];
  return result.error.issues.map(issue => {
    const name = String(issue.path[0]);
    // Una obligatoria ausente: el mensaje ya dice qué falta. Los secretos nunca se muestran.
    if (REQUIRED_VARIABLES.has(name) && !env[name]) return issue.message;
    const shown = SECRET_VARIABLES.has(name) ? '[oculto]' : JSON.stringify(env[name] ?? '');
    return `${name}=${shown}: ${issue.message}`;
  });
}

/** Errores de las variables OPCIONALES, uno por variable ("NOMBRE="valor": motivo"). Lista vacía si todo es válido. */
export function validateEnv(env: NodeJS.ProcessEnv): string[] {
  return formatIssues(envSchema, env);
}

/** Todos los errores de configuración de arranque: variables inválidas y secretos obligatorios ausentes. */
export function validateConfig(env: NodeJS.ProcessEnv): string[] {
  return formatIssues(schemaFor(env), env);
}

/** La configuración no es válida: `issues` lista cada problema; el mensaje los junta. */
export class ConfigError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Configuración no válida:\n${issues.map(i => `  - ${i}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

// ── Lectura tipada ─────────────────────────────────────────────────────────────────────────────

const positiveIntOr = (value: string | undefined, fallback: number): number => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

/**
 * Configuración tipada. Cada propiedad lee la variable en el momento del acceso y reproduce exactamente la
 * interpretación que tenía el código que la usaba (mismos valores por defecto, mismo tratamiento de lo vacío).
 */
export function createConfig(getEnv: () => NodeJS.ProcessEnv) {
  const raw = (name: EnvName): string | undefined => getEnv()[name];
  return {
    // Entorno y servidor
    get nodeEnv(): string | undefined { return raw('NODE_ENV'); },
    get isProduction(): boolean { return raw('NODE_ENV') === 'production'; },
    get isDocker(): boolean { return raw('IS_DOCKER') === 'true'; },
    get port(): number { return Number(raw('PORT')) || DEFAULTS.PORT; },
    /** URL base del motor PDF, sin barras finales. */
    get pythonEngineUrl(): string { return (raw('PYTHON_ENGINE_URL') || DEFAULTS.PYTHON_ENGINE_URL).replace(/\/+$/, ''); },
    /** TRUST_PROXY tal cual (undefined = no definida; app.ts la interpreta). */
    get trustProxy(): string | undefined { return raw('TRUST_PROXY'); },
    /** ALLOWED_ORIGINS ya separado por comas. */
    get corsOrigins(): string[] { const v = raw('ALLOWED_ORIGINS'); return v ? v.split(',').map(o => o.trim()) : []; },
    /** PUBLIC_BASE_URL tal cual (vacía = undefined); quien la usa la recorta y la valida. */
    get publicBaseUrl(): string | undefined { return raw('PUBLIC_BASE_URL') || undefined; },
    get verifyBaseUrl(): string | undefined { return raw('VERIFY_BASE_URL') || undefined; },

    // Secretos
    get jwtSecret(): string | undefined { return raw('JWT_SECRET'); },
    get superadminJwtSecret(): string | undefined { return raw('SUPERADMIN_JWT_SECRET'); },
    get cryptoSecret(): string | undefined { return raw('CRYPTO_SECRET'); },
    get engineApiKey(): string | undefined { return raw('ENGINE_API_KEY'); },

    // Conservación y documentos
    get retentionYears(): number {
      const v = Number(raw('RETENTION_YEARS'));
      return Number.isInteger(v) && v >= 1 ? v : DEFAULTS.RETENTION_YEARS;
    },
    get displayTimezone(): string { return raw('DISPLAY_TIMEZONE') || DEFAULTS.DISPLAY_TIMEZONE; },
    get lockTimeoutMinutes(): number {
      const minutes = Number(raw('LOCK_TIMEOUT_MINUTES'));
      return Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULTS.LOCK_TIMEOUT_MINUTES;
    },
    /** T-05.2b: fecha (inclusive) hasta la que se acepta la AGENT_KEY por departamento; null = sin límite (transición abierta) */
    get agentKeyLegacyUntil(): Date | null {
      const raw_ = raw('AGENT_KEY_LEGACY_UNTIL');
      const ms = raw_ ? Date.parse(raw_) : NaN;
      // una fecha sin hora vale hasta el final de ese día (UTC)
      return Number.isNaN(ms) ? null : new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw_ as string) ? ms + 86_400_000 - 1 : ms);
    },
    /** T-05.3b: ventana en la que el mismo PDF (hash) del mismo agente con Idempotency-Key se rechaza como duplicado */
    /** ADR-0016: horas máximas desde el inicio de la sesión con que se firmó sin conexión hasta que llega el sobre */
    get offlineSignatureMaxHours(): number { return positiveIntOr(raw('OFFLINE_SIGNATURE_MAX_HOURS'), DEFAULTS.OFFLINE_SIGNATURE_MAX_HOURS); },
    /** ADR-0016: clave privada de la cola sellada; undefined = firma sin conexión no disponible */
    get offlineQueueMaxSignatures(): number { return positiveIntOr(raw('OFFLINE_QUEUE_MAX_SIGNATURES'), DEFAULTS.OFFLINE_QUEUE_MAX_SIGNATURES); },
    get offlineQueueKeyFile(): string | undefined { return raw('OFFLINE_QUEUE_KEY_FILE') || undefined; },
    get uploadDuplicateWindowMinutes(): number {
      return positiveIntOr(raw('UPLOAD_DUPLICATE_WINDOW_MINUTES'), DEFAULTS.UPLOAD_DUPLICATE_WINDOW_MINUTES);
    },
    get pdfTextTimeoutMs(): number { return positiveIntOr(raw('PDF_TEXT_TIMEOUT_MS'), DEFAULTS.PDF_TEXT_TIMEOUT_MS); },
    get pdfTextMaxPages(): number { return positiveIntOr(raw('PDF_TEXT_MAX_PAGES'), DEFAULTS.PDF_TEXT_MAX_PAGES); },
    get padesRenewBeforeDays(): number { return Math.max(Number(raw('PADES_RENEW_BEFORE_DAYS')) || DEFAULTS.PADES_RENEW_BEFORE_DAYS, 1); },
    get tsaPolicyRaw(): string | undefined { return raw('TSA_POLICY'); },

    // Control de reloj (T-03.6): lista vacía = comprobación no configurada
    get ntpServers(): string[] { return splitNtpServers(raw('NTP_SERVERS')); },
    /** Deriva máxima tolerada (ms) entre el reloj del servidor y el NTP antes de avisar. */
    get ntpMaxDriftMs(): number { return positiveIntOr(raw('NTP_MAX_DRIFT_MS'), DEFAULTS.NTP_MAX_DRIFT_MS); },

    // Sesiones y límites
    get deviceTokenTtl(): string { return raw('DEVICE_TOKEN_TTL') || DEFAULTS.DEVICE_TOKEN_TTL; },
    get loginRateLimitMax(): number { return Number(raw('LOGIN_RATE_LIMIT_MAX') || DEFAULTS.LOGIN_RATE_LIMIT_MAX); },
    get superadminLoginRateLimitMax(): number { return Number(raw('SUPERADMIN_LOGIN_RATE_LIMIT_MAX') || DEFAULTS.SUPERADMIN_LOGIN_RATE_LIMIT_MAX); },
    get telemetryRateLimitMax(): number { return Number(raw('TELEMETRY_RATE_LIMIT_MAX') || DEFAULTS.TELEMETRY_RATE_LIMIT_MAX); },
    get verifyRateLimitMax(): number { return Number(raw('VERIFY_RATE_LIMIT_MAX') || DEFAULTS.VERIFY_RATE_LIMIT_MAX); },
    get apiV1RateLimitPerMinute(): number { return Number(raw('API_V1_RATE_LIMIT_PER_MINUTE')) || DEFAULTS.API_V1_RATE_LIMIT_PER_MINUTE; },
    get licenseCheckIntervalMs(): number { return Number(raw('LICENSE_CHECK_INTERVAL_MS')) || DEFAULTS.LICENSE_CHECK_INTERVAL_MS; },
    get licensePublicKeyPath(): string | undefined { return raw('LICENSE_PUBLIC_KEY_PATH') || undefined; },
    /** T-05.1: rutas de la clave y del certificado de la CA de agentes (Docker secrets); undefined si no hay CA */
    get agentCaKeyFile(): string | undefined { return raw('AGENT_CA_KEY_FILE') || undefined; },
    get agentCaCertFile(): string | undefined { return raw('AGENT_CA_CERT_FILE') || undefined; },
    /** T-09.1: archivo con el token de configuración inicial (/setup); undefined si no está configurado */
    get firstRunTokenFile(): string | undefined { return raw('FIRST_RUN_TOKEN_FILE') || undefined; },
    /** T-06.1: certificado TLS del servidor (público); undefined fuera de Docker */
    get tlsCertFile(): string | undefined { return raw('TLS_CERT_FILE') || undefined; },
    get agentDownloadsDir(): string { return raw('AGENT_DOWNLOADS_DIR') || path.join(process.cwd(), 'downloads'); },

    /** REDIS_URL (vacía = undefined): con ella varias réplicas comparten Socket.io, límites y cerrojos (lib/redis.ts). */
    get redisUrl(): string | undefined { return raw('REDIS_URL') || undefined; },

    // Interruptores
    get admin2faRequired(): boolean { return raw('ADMIN_2FA_REQUIRED') === 'true'; },
    get webhookAllowHttp(): boolean { return raw('WEBHOOK_ALLOW_HTTP') === 'true'; },
    get webhookAllowedHosts(): string[] {
      return (raw('WEBHOOK_ALLOWED_HOSTS') || '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean);
    },
    get seedDemo(): boolean { return raw('SEED_DEMO') === 'true'; },

    // Clave biométrica del servidor
    get biometricKeysDir(): string { return raw('BIOMETRIC_KEYS_DIR') || path.join(os.homedir(), '.clinicsign', 'keys'); },
    get biometricKeyGraceHours(): number {
      const hours = Number(raw('BIOMETRIC_KEY_GRACE_HOURS'));
      return Number.isFinite(hours) && hours >= 0 ? hours : DEFAULTS.BIOMETRIC_KEY_GRACE_HOURS;
    },

    // Impresión, SIEM y registro
    get cupsServer(): string { return (raw('CUPS_SERVER') ?? '').trim(); },
    get siemSyslogHost(): string | undefined { return raw('SIEM_SYSLOG_HOST')?.trim(); },
    get siemSyslogPort(): number { return Number(raw('SIEM_SYSLOG_PORT')) || DEFAULTS.SIEM_SYSLOG_PORT; },
    get siemSyslogProtocol(): 'udp' | 'tcp' { return raw('SIEM_SYSLOG_PROTOCOL') === 'tcp' ? 'tcp' : 'udp'; },
    get siemIncludeDescription(): boolean { return raw('SIEM_INCLUDE_DESCRIPTION') === 'true'; },
    get siemAppName(): string { return raw('SIEM_APP_NAME') || DEFAULTS.SIEM_APP_NAME; },
    get logLevelRaw(): string | undefined { return raw('LOG_LEVEL'); },

    // Credenciales iniciales (solo la siembra; quien las usa descarta las vacías)
    get defaultTenantPassword(): string | undefined { return raw('DEFAULT_TENANT_PASSWORD'); },
    get initialItPin(): string | undefined { return raw('INITIAL_IT_PIN'); },
    get superadminUsername(): string | undefined { return raw('SUPERADMIN_USERNAME'); },
    get superadminInitialPassword(): string | undefined { return raw('SUPERADMIN_INITIAL_PASSWORD'); },
  };
}

export type Config = ReturnType<typeof createConfig>;

/** Configuración del proceso: lee `process.env` en cada acceso. */
export const config: Config = createConfig(() => process.env);

/** Configuración de un entorno concreto (funciones que reciben `env` para poder probarlas). */
export const configFrom = (env: NodeJS.ProcessEnv): Config => createConfig(() => env);

export interface LoadedConfig {
  config: Config;
  /** Secretos obligatorios ya comprobados (no vacíos). */
  jwtSecret: string;
  superadminJwtSecret: string;
}

/**
 * Valida el entorno y devuelve la configuración. Lanza `ConfigError` con TODOS los problemas si falta una
 * variable obligatoria o alguna tiene un valor no válido. No lee archivos ni termina el proceso (lo hace config.ts).
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): LoadedConfig {
  const result = schemaFor(env).safeParse(env);
  if (!result.success) throw new ConfigError(formatIssues(schemaFor(env), env));
  const data = result.data as { JWT_SECRET: string; SUPERADMIN_JWT_SECRET: string };
  return { config: configFrom(env), jwtSecret: data.JWT_SECRET, superadminJwtSecret: data.SUPERADMIN_JWT_SECRET };
}
