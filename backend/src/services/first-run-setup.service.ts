import fs from 'fs';
import { createHash, timingSafeEqual } from 'crypto';
import bcrypt from 'bcryptjs';
import prisma from '../lib/prisma';
import { runAsSystem } from '../lib/tenant-context';
import { config } from '../config-schema';
import { AppError } from '../errors';
import { auditGlobal } from './audit.service';
import {
  DEFAULT_TENANT_SLUG, isValidPin, PIN_RULE_MESSAGE, ROLES, SUPERADMIN_PASSWORD_MIN_LENGTH, TENANT_PASSWORD_MIN_LENGTH,
} from '../constants';

/**
 * Configuración inicial de la instalación (T-09.1).
 *
 * Ningún secreto inicial pasa por el log. `setup-install.sh` genera un token aleatorio en `secrets/first_run_token`
 * (0600) y docker-compose lo monta como Docker secret (`FIRST_RUN_TOKEN_FILE`). Mientras no exista ningún SuperAdmin
 * y el token tenga menos de `FIRST_RUN_TOKEN_TTL_MS` (contado desde la última vez que se escribió el archivo),
 * `/api/setup` permite crear el SuperAdmin y fijar la contraseña del departamento por defecto y el PIN del perfil IT.
 * En cuanto existe un SuperAdmin, `/api/setup` responde 404 para siempre: el token deja de servir aunque siga en disco.
 * Si caduca, IT lo regenera con `scripts/first-run-token.sh --renew`.
 */

export const FIRST_RUN_TOKEN_TTL_MS = 60 * 60 * 1000;
const SUPERADMIN_USERNAME_RE = /^[A-Za-z0-9._-]{3,64}$/;
const SETUP_LOCK_KEY = 'clinicsign:first-run-setup';

export const SETUP_NOT_AVAILABLE = 'SETUP_NOT_AVAILABLE';
export const SETUP_INVALID_TOKEN = 'SETUP_INVALID_TOKEN';

interface TokenState { token: string; expiresAt: Date }

/** Token vigente del archivo, o null si no hay archivo, está vacío o ha caducado. Nunca lo escribe en el log. */
function readValidToken(now: Date): TokenState | null {
  const file = config.firstRunTokenFile;
  if (!file) return null;
  let token: string;
  let mtimeMs: number;
  try {
    token = fs.readFileSync(file, 'utf8').trim();
    mtimeMs = fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
  if (token.length < 32) return null;
  const expiresAt = new Date(mtimeMs + FIRST_RUN_TOKEN_TTL_MS);
  if (expiresAt.getTime() <= now.getTime()) return null;
  return { token, expiresAt };
}

/** Comparación en tiempo constante (se comparan los SHA-256, de longitud fija). */
function tokenMatches(expected: string, given: unknown): boolean {
  if (typeof given !== 'string' || given.length === 0 || given.length > 512) return false;
  const a = createHash('sha256').update(expected, 'utf8').digest();
  const b = createHash('sha256').update(given.trim(), 'utf8').digest();
  return timingSafeEqual(a, b);
}

const superAdminCount = () => runAsSystem('configuración inicial: ¿existe SuperAdmin?', () => prisma.superAdmin.count());

/** ¿Está disponible /setup? Devuelve la caducidad del token o null (el controlador responde 404). */
export async function setupStatus(now = new Date()): Promise<{ expiresAt: Date } | null> {
  if ((await superAdminCount()) > 0) return null;
  const state = readValidToken(now);
  return state ? { expiresAt: state.expiresAt } : null;
}

export interface SetupInput {
  token: unknown;
  username: unknown;
  password: unknown;
  tenantPassword: unknown;
  itPin: unknown;
}

function validate(input: SetupInput): { username: string; password: string; tenantPassword: string; itPin: string } {
  const { username, password, tenantPassword, itPin } = input;
  if (typeof username !== 'string' || !SUPERADMIN_USERNAME_RE.test(username)) {
    throw new AppError('El usuario del SuperAdmin debe tener de 3 a 64 caracteres: letras, números, punto, guion o guion bajo.', 400, 'VALIDATION_ERROR');
  }
  if (typeof password !== 'string' || password.length < SUPERADMIN_PASSWORD_MIN_LENGTH || password.length > 256) {
    throw new AppError(`La contraseña del SuperAdmin debe tener al menos ${SUPERADMIN_PASSWORD_MIN_LENGTH} caracteres.`, 400, 'WEAK_SECRET');
  }
  if (typeof tenantPassword !== 'string' || tenantPassword.length < TENANT_PASSWORD_MIN_LENGTH || tenantPassword.length > 256) {
    throw new AppError(`La contraseña del departamento debe tener al menos ${TENANT_PASSWORD_MIN_LENGTH} caracteres.`, 400, 'WEAK_SECRET');
  }
  if (tenantPassword === password) {
    throw new AppError('La contraseña del departamento no puede ser la misma que la del SuperAdmin.', 400, 'WEAK_SECRET');
  }
  if (!isValidPin(itPin)) {
    throw new AppError(`PIN del perfil IT no válido. ${PIN_RULE_MESSAGE}`, 400, 'VALIDATION_ERROR');
  }
  return { username, password, tenantPassword, itPin };
}

/**
 * Crea el SuperAdmin y fija los secretos del departamento por defecto y del perfil IT, todo en una transacción.
 * 404 si /setup ya no está disponible (ya hay SuperAdmin, o el token falta o caducó); 403 si el token no coincide.
 */
export async function completeSetup(input: SetupInput, now = new Date()): Promise<{ username: string }> {
  const state = (await superAdminCount()) === 0 ? readValidToken(now) : null;
  if (!state) throw new AppError('No disponible.', 404, SETUP_NOT_AVAILABLE);
  if (!tokenMatches(state.token, input.token)) {
    throw new AppError('El token de configuración no es válido.', 403, SETUP_INVALID_TOKEN);
  }
  const data = validate(input);
  const [passwordHash, tenantHash, pinHash] = await Promise.all([
    bcrypt.hash(data.password, 10), bcrypt.hash(data.tenantPassword, 10), bcrypt.hash(data.itPin, 10),
  ]);

  await runAsSystem('configuración inicial (/setup)', () => prisma.$transaction(async (tx) => {
    // Dos peticiones simultáneas: la segunda espera aquí y después ya ve el SuperAdmin creado
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${SETUP_LOCK_KEY}, 0))`;
    if ((await tx.superAdmin.count()) > 0) throw new AppError('No disponible.', 404, SETUP_NOT_AVAILABLE);

    const tenant = await tx.tenant.findUnique({ where: { slug: DEFAULT_TENANT_SLUG }, select: { id: true } });
    if (!tenant) throw new AppError(`No existe el departamento '${DEFAULT_TENANT_SLUG}': revise que db-migrate terminó bien.`, 409, 'SETUP_NO_DEFAULT_TENANT');

    await tx.superAdmin.create({
      data: { username: data.username, name: 'Global IT Administrator', password: passwordHash, mustChangeSecret: false },
    });
    await tx.tenant.update({ where: { id: tenant.id }, data: { password: tenantHash, mustChangeSecret: false } });

    const it = await tx.user.findFirst({ where: { tenantId: tenant.id, role: ROLES.IT }, orderBy: { operatorId: 'asc' }, select: { id: true } });
    if (it) {
      await tx.user.update({ where: { id: it.id }, data: { pin: pinHash, mustChangeSecret: false } });
    } else {
      await tx.user.create({ data: { tenantId: tenant.id, operatorId: 'IT-ADMIN', name: 'Administrador de Sistemas', role: ROLES.IT, pin: pinHash } });
    }
  }));

  // Sin secretos en la descripción (solo qué se hizo)
  await auditGlobal({
    eventType: 'SECRET_CHANGED',
    operatorId: `SUPERADMIN:${data.username}`,
    description: 'Configuración inicial (/setup): SuperAdmin creado y secretos del departamento por defecto y del perfil IT fijados.',
  });
  return { username: data.username };
}
