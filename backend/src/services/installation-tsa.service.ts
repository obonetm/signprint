import crypto from 'crypto';
import { z } from 'zod';
import prisma from '../lib/prisma';
import { runAsSystem } from '../lib/tenant-context';
import { logger } from '../lib/logger';
import { AppError } from '../errors';
import { CryptoError, decryptString, encryptString } from '../utils/crypto';
import { ENGINE_KEY_REJECTED_MESSAGE, engineFetch } from '../lib/engine-client';
import { prop } from '../utils/unknown';

/**
 * T-03.7b (ADR-0017): TSA de toda la instalación, configurada por SuperAdmin desde la pantalla «Sello de tiempo».
 *
 * Se guarda en `InstallationSetting` (clave `tsa`, solo app_superadmin por RLS) como JSON: la lista de TSA en orden de
 * preferencia y las raíces de confianza confirmadas. Los secretos (contraseña, token, .p12 de cliente y su
 * contraseña) van cifrados con CRYPTO_SECRET, cada uno ligado a su TSA y su campo, y nunca salen por la API: se
 * informa de si están configurados. El backend envía la configuración al motor en cada sellado (`tsa_config`);
 * si no hay ninguna TSA en la pantalla, el motor usa sus variables de entorno (ENABLE_TSA/TSA_URLS).
 */

export const TSA_SETTING_KEY = 'tsa';
export const MAX_TSAS = 5;
export const MAX_TRUST_ROOTS = 10;
/** ADR-0017: un cambio tarda como mucho esto en llegar a cada réplica del backend. */
export const TSA_CONFIG_CACHE_MS = 30_000;
const MAX_SECRET = 4096;
const MAX_CLIENT_CERT_B64 = 64 * 1024;
const MAX_ROOT_PEM = 16 * 1024;

export const TSA_AUTH_TYPES = ['none', 'basic', 'header', 'client_cert'] as const;
export type TsaAuthType = typeof TSA_AUTH_TYPES[number];
type SecretField = 'password' | 'headerValue' | 'clientCertP12' | 'clientCertPassword';
const SECRET_FIELDS: readonly SecretField[] = ['password', 'headerValue', 'clientCertP12', 'clientCertPassword'];
/** Secretos que usa cada tipo de autenticación (los demás se descartan al cambiar de tipo). */
const SECRETS_BY_AUTH: Record<TsaAuthType, readonly SecretField[]> = {
  none: [], basic: ['password'], header: ['headerValue'], client_cert: ['clientCertP12', 'clientCertPassword'],
};
const RESERVED_HEADERS = new Set(['host', 'content-type', 'content-length', 'transfer-encoding', 'connection', 'user-agent']);

interface StoredTsa {
  id: string;
  url: string;
  auth: TsaAuthType;
  username?: string;
  headerName?: string;
  /** Cifrados con encryptString(…, secretContext(id, campo)) */
  secrets: Partial<Record<SecretField, string>>;
}

export interface StoredRoot { pem: string; sha256: string; subject: string; notAfter: string }

interface StoredConfig { tsas: StoredTsa[]; roots: StoredRoot[] }

const EMPTY: StoredConfig = { tsas: [], roots: [] };

const secretContext = (tsaId: string, field: SecretField) => `installation:tsa:${tsaId}:${field}`;

// ── Vista para la API (sin secretos) ──────────────────────────────────────

export interface TsaView {
  id: string;
  url: string;
  auth: TsaAuthType;
  username: string | null;
  headerName: string | null;
  passwordSet: boolean;
  headerValueSet: boolean;
  clientCertSet: boolean;
}

export interface TsaConfigView {
  tsas: TsaView[];
  roots: Omit<StoredRoot, 'pem'>[];
  version: number;
  updatedAt: string | null;
}

function viewOf(config: StoredConfig, version: number, updatedAt: Date | null): TsaConfigView {
  return {
    tsas: config.tsas.map(t => ({
      id: t.id, url: t.url, auth: t.auth, username: t.username ?? null, headerName: t.headerName ?? null,
      passwordSet: Boolean(t.secrets.password), headerValueSet: Boolean(t.secrets.headerValue),
      clientCertSet: Boolean(t.secrets.clientCertP12),
    })),
    roots: config.roots.map(({ sha256, subject, notAfter }) => ({ sha256, subject, notAfter })),
    version,
    updatedAt: updatedAt?.toISOString() ?? null,
  };
}

// ── Lectura y escritura ────────────────────────────────────────────────────

const storedSchema = z.object({
  tsas: z.array(z.object({
    id: z.string(), url: z.string(), auth: z.enum(TSA_AUTH_TYPES),
    username: z.string().optional(), headerName: z.string().optional(),
    secrets: z.record(z.string(), z.string()),
  })).max(MAX_TSAS),
  roots: z.array(z.object({ pem: z.string(), sha256: z.string(), subject: z.string(), notAfter: z.string() })).max(MAX_TRUST_ROOTS),
});

async function readStored(): Promise<{ config: StoredConfig; version: number; updatedAt: Date | null }> {
  const row = await runAsSystem('configuración de TSA de la instalación', () =>
    prisma.installationSetting.findUnique({ where: { key: TSA_SETTING_KEY } }));
  if (!row) return { config: EMPTY, version: 0, updatedAt: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    parsed = null;
  }
  const result = storedSchema.safeParse(parsed);
  if (!result.success) {
    logger.error('[TSA] La configuración de TSA guardada está dañada: se trata como vacía.');
    return { config: EMPTY, version: row.version, updatedAt: row.updatedAt };
  }
  return { config: result.data as StoredConfig, version: row.version, updatedAt: row.updatedAt };
}

/** Guarda con control de concurrencia: `version` es la que leyó quien edita (0 si no había configuración). */
async function writeStored(config: StoredConfig, expectedVersion: number): Promise<number> {
  const value = JSON.stringify(config);
  const saved = await runAsSystem('configuración de TSA de la instalación', async () => {
    if (expectedVersion === 0) {
      try {
        const row = await prisma.installationSetting.create({ data: { key: TSA_SETTING_KEY, value } });
        return row.version;
      } catch {
        return null; // otra sesión la creó a la vez
      }
    }
    const { count } = await prisma.installationSetting.updateMany({
      where: { key: TSA_SETTING_KEY, version: expectedVersion },
      data: { value, version: { increment: 1 } },
    });
    return count === 1 ? expectedVersion + 1 : null;
  });
  if (saved === null) {
    throw new AppError('Otra persona ha cambiado la configuración de la TSA. Recargue la página y vuelva a intentarlo.', 409, 'VERSION_CONFLICT');
  }
  invalidateTsaConfigCache();
  return saved;
}

export async function getTsaConfigView(): Promise<TsaConfigView> {
  const { config, version, updatedAt } = await readStored();
  return viewOf(config, version, updatedAt);
}

// ── Entrada de la pantalla ─────────────────────────────────────────────────

const optionalSecret = (max: number) => z.string().max(max).optional();

export const tsaInputSchema = z.object({
  /** TSA ya guardada (para conservar sus secretos si no se escriben de nuevo) */
  id: z.string().uuid().optional(),
  url: z.string().trim().max(2048)
    .regex(/^https:\/\/[^\s]+$/i, 'La URL de la TSA debe empezar por https:// y no puede tener espacios.'),
  auth: z.enum(TSA_AUTH_TYPES),
  username: z.string().trim().max(256).optional(),
  headerName: z.string().trim().max(64).optional(),
  /** Secretos: si no llegan (o llegan vacíos), se conserva el guardado de esa TSA */
  password: optionalSecret(MAX_SECRET),
  headerValue: optionalSecret(MAX_SECRET),
  clientCertP12: z.string().max(MAX_CLIENT_CERT_B64).regex(/^[A-Za-z0-9+/=\s]*$/, 'El certificado de cliente no es Base64.').optional(),
  clientCertPassword: optionalSecret(MAX_SECRET),
}).strict();

export type TsaInput = z.infer<typeof tsaInputSchema>;

export const tsaConfigInputSchema = z.object({
  tsas: z.array(tsaInputSchema).max(MAX_TSAS, `Como máximo ${MAX_TSAS} TSA.`),
  version: z.number().int().min(0),
}).strict();

function zodMessage(error: z.ZodError): string {
  return error.issues.map(i => (i.path.length ? `${i.path.join('.')}: ` : '') + i.message).join(' ');
}

export function parseTsaConfigInput(body: unknown): z.infer<typeof tsaConfigInputSchema> {
  const parsed = tsaConfigInputSchema.safeParse(body ?? {});
  if (!parsed.success) throw new AppError(zodMessage(parsed.error), 400, 'VALIDATION_ERROR');
  return parsed.data;
}

export function parseTsaInput(body: unknown): TsaInput {
  const parsed = tsaInputSchema.safeParse(body ?? {});
  if (!parsed.success) throw new AppError(zodMessage(parsed.error), 400, 'VALIDATION_ERROR');
  return parsed.data;
}

/**
 * Combina lo escrito en la pantalla con lo guardado: los secretos que no se escriben se conservan (por `id`), los
 * de otro tipo de autenticación se descartan. Comprueba que cada tipo tenga lo que necesita.
 */
function mergeTsa(input: TsaInput, previous: StoredTsa | undefined, encrypt: boolean): StoredTsa {
  const id = previous?.id ?? crypto.randomUUID();
  const label = input.url;
  const secrets: Partial<Record<SecretField, string>> = {};
  for (const field of SECRETS_BY_AUTH[input.auth]) {
    const typed = input[field];
    const value = field === 'clientCertP12' && typed ? typed.replace(/\s+/g, '') : typed;
    if (value) secrets[field] = encrypt ? encryptString(value, secretContext(id, field)) : value;
    else if (previous?.auth === input.auth && previous.secrets[field]) secrets[field] = previous.secrets[field];
  }
  const username = input.auth === 'basic' ? input.username || undefined : undefined;
  const headerName = input.auth === 'header' ? input.headerName || undefined : undefined;

  if (input.auth === 'basic') {
    if (!username || !secrets.password) throw new AppError(`${label}: la autenticación básica necesita usuario y contraseña.`, 400, 'VALIDATION_ERROR');
    if (username.includes(':')) throw new AppError(`${label}: el usuario no puede contener «:».`, 400, 'VALIDATION_ERROR');
  }
  if (input.auth === 'header') {
    if (!headerName || !secrets.headerValue) throw new AppError(`${label}: la autenticación por cabecera necesita el nombre y el valor.`, 400, 'VALIDATION_ERROR');
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/.test(headerName) || RESERVED_HEADERS.has(headerName.toLowerCase())) {
      throw new AppError(`${label}: el nombre de la cabecera no es válido.`, 400, 'VALIDATION_ERROR');
    }
    if (input.headerValue && /[\r\n]/.test(input.headerValue)) throw new AppError(`${label}: el valor de la cabecera no puede tener saltos de línea.`, 400, 'VALIDATION_ERROR');
  }
  if (input.auth === 'client_cert' && !secrets.clientCertP12) {
    throw new AppError(`${label}: la autenticación con certificado de cliente necesita el archivo .p12.`, 400, 'VALIDATION_ERROR');
  }
  return { id, url: input.url, auth: input.auth, username, headerName, secrets };
}

export interface TsaChange { tsasBefore: number; tsasAfter: number; auths: TsaAuthType[] }

/** Sustituye la lista de TSA (orden incluido). Devuelve la vista nueva y un resumen para la auditoría. */
export async function saveTsaList(tsas: TsaInput[], version: number): Promise<{ view: TsaConfigView; change: TsaChange }> {
  const { config, version: current } = await readStored();
  if (version !== current) {
    throw new AppError('Otra persona ha cambiado la configuración de la TSA. Recargue la página y vuelva a intentarlo.', 409, 'VERSION_CONFLICT');
  }
  const urls = tsas.map(t => t.url.toLowerCase());
  if (new Set(urls).size !== urls.length) throw new AppError('Hay dos TSA con la misma URL.', 400, 'VALIDATION_ERROR');
  const byId = new Map(config.tsas.map(t => [t.id, t]));
  const next: StoredConfig = { roots: config.roots, tsas: tsas.map(t => mergeTsa(t, t.id ? byId.get(t.id) : undefined, true)) };
  const saved = await writeStored(next, current);
  const { updatedAt } = await readStored();
  return {
    view: viewOf(next, saved, updatedAt),
    change: { tsasBefore: config.tsas.length, tsasAfter: next.tsas.length, auths: next.tsas.map(t => t.auth) },
  };
}

// ── Raíces de confianza ────────────────────────────────────────────────────

/** Certificado raíz en PEM, comprobado con node:crypto. */
export function parseRootPem(pem: unknown): StoredRoot {
  if (typeof pem !== 'string' || pem.length > MAX_ROOT_PEM || !pem.includes('-----BEGIN CERTIFICATE-----')) {
    throw new AppError('El certificado raíz debe estar en formato PEM (-----BEGIN CERTIFICATE-----).', 400, 'VALIDATION_ERROR');
  }
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  if (blocks.length !== 1) throw new AppError('Suba un único certificado raíz por archivo.', 400, 'VALIDATION_ERROR');
  let cert: crypto.X509Certificate;
  try {
    cert = new crypto.X509Certificate(blocks[0]);
  } catch {
    throw new AppError('El archivo no es un certificado X.509 válido.', 400, 'VALIDATION_ERROR');
  }
  if (!cert.ca) throw new AppError('El certificado no es de una autoridad de certificación (CA): no puede ser una raíz de confianza.', 400, 'VALIDATION_ERROR');
  return {
    pem: blocks[0] + '\n',
    sha256: crypto.createHash('sha256').update(cert.raw).digest('hex'),
    subject: cert.subject.replace(/\n/g, ', '),
    notAfter: new Date(cert.validTo).toISOString(),
  };
}

export async function addTrustRoot(pem: unknown, version: number): Promise<{ view: TsaConfigView; root: StoredRoot }> {
  const root = parseRootPem(pem);
  const { config, version: current } = await readStored();
  if (version !== current) {
    throw new AppError('Otra persona ha cambiado la configuración de la TSA. Recargue la página y vuelva a intentarlo.', 409, 'VERSION_CONFLICT');
  }
  if (config.roots.some(r => r.sha256 === root.sha256)) return { view: viewOf(config, current, null), root };
  if (config.roots.length >= MAX_TRUST_ROOTS) throw new AppError(`Como máximo ${MAX_TRUST_ROOTS} raíces de confianza.`, 400, 'VALIDATION_ERROR');
  const next = { ...config, roots: [...config.roots, root] };
  const saved = await writeStored(next, current);
  return { view: viewOf(next, saved, new Date()), root };
}

export async function removeTrustRoot(sha256: string, version: number): Promise<{ view: TsaConfigView; removed: StoredRoot | null }> {
  const { config, version: current } = await readStored();
  if (version !== current) {
    throw new AppError('Otra persona ha cambiado la configuración de la TSA. Recargue la página y vuelva a intentarlo.', 409, 'VERSION_CONFLICT');
  }
  const removed = config.roots.find(r => r.sha256 === sha256) ?? null;
  if (!removed) return { view: viewOf(config, current, null), removed };
  const next = { ...config, roots: config.roots.filter(r => r.sha256 !== sha256) };
  const saved = await writeStored(next, current);
  return { view: viewOf(next, saved, new Date()), removed };
}

// ── Configuración para el motor ────────────────────────────────────────────

interface EngineTsa {
  url: string; auth: TsaAuthType; username?: string; password?: string; headerName?: string; headerValue?: string;
  clientCertP12?: string; clientCertPassword?: string;
}

function decryptTsa(tsa: StoredTsa, plainSecrets = false): EngineTsa {
  const out: EngineTsa = { url: tsa.url, auth: tsa.auth };
  if (tsa.username) out.username = tsa.username;
  if (tsa.headerName) out.headerName = tsa.headerName;
  for (const field of SECRETS_BY_AUTH[tsa.auth]) {
    const value = tsa.secrets[field];
    if (!value) continue;
    try {
      out[field] = plainSecrets ? value : decryptString(value, secretContext(tsa.id, field));
    } catch (error) {
      if (!(error instanceof CryptoError)) throw error;
      throw new AppError(`Las credenciales guardadas de la TSA ${tsa.url} no se pueden descifrar (CRYPTO_SECRET distinto o dato dañado). Vuelva a escribirlas en «Sello de tiempo».`, 422, 'TSA_CONFIG_UNREADABLE');
    }
  }
  return out;
}

let cache: { json: string | null; expires: number } | null = null;

export function invalidateTsaConfigCache(): void {
  cache = null;
}

/**
 * `tsa_config` para el motor (JSON con las credenciales en claro, solo por la red interna con X-Engine-Key), o null
 * si la pantalla no tiene ni TSA ni raíces (el motor usa entonces sus variables de entorno). Caché de 30 s (ADR-0017).
 */
export async function engineTsaConfig(now = Date.now()): Promise<string | null> {
  if (cache && cache.expires > now) return cache.json;
  const { config } = await readStored();
  const json = config.tsas.length || config.roots.length
    ? JSON.stringify({ tsas: config.tsas.map(t => decryptTsa(t)), trustRootsPem: config.roots.map(r => r.pem) })
    : null;
  cache = { json, expires: now + TSA_CONFIG_CACHE_MS };
  return json;
}

/** ¿Hay alguna TSA configurada en la pantalla? */
export async function hasScreenTsa(): Promise<boolean> {
  const { config } = await readStored();
  return config.tsas.length > 0;
}

// ── Probar conexión ────────────────────────────────────────────────────────

export interface TsaTestResult {
  ok: boolean;
  url: string;
  error?: string;
  genTime?: string;
  trusted?: boolean;
  reason?: string;
  tsaCertificate?: Record<string, unknown>;
  chain?: Record<string, unknown>[];
  /** Raíz con la que se cierra la cadena; con `pem` para confirmarla (no se guarda sin confirmar) */
  root?: Record<string, unknown> & { pem?: string; sha256?: string };
  /** La raíz ya está entre las confirmadas */
  rootConfirmed?: boolean;
}

/**
 * Pide al motor un sello de prueba con la TSA tal como está escrita en la pantalla (sin guardarla). Los secretos que no
 * se escriben se toman de la TSA guardada con ese `id`. Se prueban las raíces confirmadas y las que traiga la respuesta.
 */
export async function testTsa(input: TsaInput): Promise<TsaTestResult> {
  const { config } = await readStored();
  const previous = input.id ? config.tsas.find(t => t.id === input.id) : undefined;
  // Los secretos nuevos llegan en claro y los guardados se descifran: se combinan sin volver a cifrar
  const decryptedPrevious = previous ? { ...previous, secrets: decryptSecrets(previous) } : undefined;
  const merged = mergeTsa(input, decryptedPrevious, false);
  const body = JSON.stringify({ tsa: decryptTsa(merged, true), trustRootsPem: config.roots.map(r => r.pem) });

  let res: Response;
  try {
    res = await engineFetch('/api/tsa/test', { body, headers: { 'Content-Type': 'application/json' }, timeoutMs: 30_000 });
  } catch {
    throw new AppError('El motor de firma no responde: no se puede probar la TSA ahora.', 503);
  }
  if (res.status === 401) throw new AppError(ENGINE_KEY_REJECTED_MESSAGE, 502);
  const payload: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = prop(payload, 'detail');
    throw new AppError(typeof detail === 'string' ? detail : 'El motor no pudo probar la TSA.', res.status === 422 ? 422 : 502);
  }
  const result = parseTestResult(payload);
  if (!result) throw new AppError('El motor devolvió una respuesta no válida al probar la TSA.', 502);
  if (result.root?.sha256) result.rootConfirmed = config.roots.some(r => r.sha256 === result.root?.sha256);
  return result;
}

function decryptSecrets(tsa: StoredTsa): Partial<Record<SecretField, string>> {
  const out: Partial<Record<SecretField, string>> = {};
  const plain = decryptTsa(tsa);
  for (const field of SECRET_FIELDS) if (plain[field]) out[field] = plain[field];
  return out;
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** INT-3: la respuesta del motor con la forma esperada, o null. */
export function parseTestResult(raw: unknown): TsaTestResult | null {
  if (!isRecord(raw) || typeof raw.ok !== 'boolean' || typeof raw.url !== 'string') return null;
  const out: TsaTestResult = { ok: raw.ok, url: raw.url };
  for (const key of ['error', 'genTime', 'reason'] as const) if (typeof raw[key] === 'string') out[key] = raw[key] as string;
  if (typeof raw.trusted === 'boolean') out.trusted = raw.trusted;
  if (isRecord(raw.tsaCertificate)) out.tsaCertificate = raw.tsaCertificate;
  if (Array.isArray(raw.chain)) out.chain = raw.chain.filter(isRecord);
  if (isRecord(raw.root) && typeof raw.root.sha256 === 'string' && /^[0-9a-f]{64}$/.test(raw.root.sha256)) {
    out.root = raw.root as TsaTestResult['root'];
  }
  return out;
}
