import crypto from 'crypto';
import { runAsSystem, runAsTenant } from '../lib/tenant-context';
import prisma from '../lib/prisma';
import { AppError } from '../errors';
import { audit } from './audit.service';

/**
 * Claves de la API v1 (plan de evolución, tarea D1).
 *
 * Formato: `clinicsign_<12 hex>_<43 base64url>`. La primera parte (prefijo) es pública: identifica la clave en los
 * listados y sirve para buscarla; la clave entera solo se muestra al crearla y en BD se guarda su SHA-256
 * (256 bits de entropía: un hash rápido basta, como en la clave del agente). Cada clave pertenece a un
 * departamento y tiene permisos (scopes); revocarla es inmediato.
 */

export const API_SCOPES = ['documents:create', 'documents:read', 'webhooks:manage'] as const;
export type ApiScope = typeof API_SCOPES[number];

const KEY_RE = /^(clinicsign_[0-9a-f]{12})_[A-Za-z0-9_-]{43}$/;
const NAME_MAX = 80;
const MAX_ACTIVE_KEYS = 20;
/** lastUsedAt se actualiza como mucho una vez por minuto (no una escritura en BD por petición). */
const LAST_USED_RESOLUTION_MS = 60_000;

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest();

export interface AuthenticatedApiKey {
  id: string;
  tenantId: string;
  name: string;
  scopes: ApiScope[];
}

function parseScopes(raw: string): ApiScope[] {
  return raw.split(',').map(s => s.trim()).filter((s): s is ApiScope => (API_SCOPES as readonly string[]).includes(s));
}

export function validateScopes(input: unknown): ApiScope[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new AppError(`Indique al menos un permiso: ${API_SCOPES.join(', ')}.`, 400, 'INVALID_SCOPES');
  }
  const unknown = input.filter(s => typeof s !== 'string' || !(API_SCOPES as readonly string[]).includes(s));
  if (unknown.length > 0) throw new AppError(`Permisos desconocidos: ${unknown.map(String).join(', ')}.`, 400, 'INVALID_SCOPES');
  return [...new Set(input as ApiScope[])];
}

/** Crea una clave y la devuelve en claro por única vez. */
export async function createApiKey(tenantId: string, operatorId: string, name: unknown, scopes: unknown) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > NAME_MAX) {
    throw new AppError(`Indique un nombre para la clave (máximo ${NAME_MAX} caracteres), p. ej. el sistema que la usará.`, 400, 'INVALID_NAME');
  }
  const validScopes = validateScopes(scopes);
  const active = await prisma.apiKey.count({ where: { tenantId, revokedAt: null } });
  if (active >= MAX_ACTIVE_KEYS) throw new AppError(`Máximo ${MAX_ACTIVE_KEYS} claves activas por departamento: revoque alguna antes.`, 409, 'TOO_MANY_KEYS');

  const prefix = `clinicsign_${crypto.randomBytes(6).toString('hex')}`;
  const key = `${prefix}_${crypto.randomBytes(32).toString('base64url')}`;
  const created = await prisma.apiKey.create({
    data: { tenantId, name: name.trim(), prefix, keyHash: sha256(key).toString('hex'), scopes: validScopes.join(','), createdBy: operatorId },
  });
  await audit({ tenantId, eventType: 'API_KEY_CREATED', operatorId, description: `Clave de la API «${created.name}» (${prefix}) con permisos ${validScopes.join(', ')}.` });
  return { key, apiKey: toDto(created) };
}

function toDto(k: { id: string; name: string; prefix: string; scopes: string; createdBy: string; createdAt: Date; lastUsedAt: Date | null; revokedAt: Date | null }) {
  return { id: k.id, name: k.name, prefix: k.prefix, scopes: parseScopes(k.scopes), createdBy: k.createdBy, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt, revokedAt: k.revokedAt };
}

export async function listApiKeys(tenantId: string) {
  const keys = await prisma.apiKey.findMany({ where: { tenantId }, orderBy: [{ revokedAt: 'asc' }, { createdAt: 'desc' }] });
  return keys.map(toDto);
}

export async function revokeApiKey(tenantId: string, operatorId: string, id: string) {
  const key = await prisma.apiKey.findFirst({ where: { id, tenantId } });
  if (!key) throw new AppError('Clave no encontrada.', 404, 'API_KEY_NOT_FOUND');
  if (key.revokedAt) return toDto(key);
  const updated = await prisma.apiKey.update({ where: { id }, data: { revokedAt: new Date() } });
  await audit({ tenantId, eventType: 'API_KEY_REVOKED', operatorId, description: `Clave de la API «${key.name}» (${key.prefix}) revocada.` });
  return toDto(updated);
}

/** Comprueba la clave presentada (tiempo constante). null si no es válida, está revocada o su departamento está inactivo. */
export async function authenticateApiKey(presented: unknown): Promise<AuthenticatedApiKey | null> {
  if (typeof presented !== 'string') return null;
  const match = KEY_RE.exec(presented);
  if (!match) return null;
  // Antes de autenticar no hay departamento: la búsqueda por prefijo es global (ADR-0011)
  const row = await runAsSystem('autenticar clave de API por prefijo', () =>
    prisma.apiKey.findUnique({ where: { prefix: match[1] }, include: { tenant: { select: { isActive: true } } } }));
  // Se calcula el hash aunque no exista la clave: el tiempo de respuesta no revela qué prefijos existen
  const actual = sha256(presented);
  if (!row) return null;
  const expected = Buffer.from(row.keyHash, 'hex');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return null;
  if (row.revokedAt || !row.tenant.isActive) return null;

  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
    await runAsTenant(row.tenantId, () => prisma.apiKey.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })).catch(() => {});
  }
  return { id: row.id, tenantId: row.tenantId, name: row.name, scopes: parseScopes(row.scopes) };
}
