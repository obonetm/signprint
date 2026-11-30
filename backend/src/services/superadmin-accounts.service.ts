// ============================================================================
// ADR-0018: varias cuentas SuperAdmin, todas iguales (una por técnico de informática)
// ============================================================================
// Cualquier SuperAdmin crea, desactiva, reactiva y restablece (contraseña y verificación en dos pasos) a los demás,
// nunca a sí mismo, y no se puede dejar la instalación sin ninguna cuenta activa. Una cuenta desactivada no entra y
// pierde sus sesiones en la siguiente petición (checkSuperAdminAccount). Todo queda en la auditoría global con el
// usuario de quien lo hizo; nunca la contraseña.
// ============================================================================

import bcrypt from 'bcryptjs';
import prisma from '../lib/prisma';
import { AppError } from '../errors';
import { SUPERADMIN_PASSWORD_MIN_LENGTH } from '../constants';
import { auditGlobal } from './audit.service';
import { disableTwoFactor } from './two-factor.service';

const USERNAME_RE = /^[A-Za-z0-9._-]{3,64}$/;

const PUBLIC_SELECT = {
  id: true, username: true, name: true, isActive: true, mustChangeSecret: true, totpEnabledAt: true, createdAt: true,
} as const;

export interface SuperAdminAccount {
  id: string;
  username: string;
  name: string;
  isActive: boolean;
  mustChangeSecret: boolean;
  twoFactorEnabled: boolean;
  createdAt: Date;
}

type Row = { id: string; username: string; name: string; isActive: boolean; mustChangeSecret: boolean; totpEnabledAt: Date | null; createdAt: Date };
const toPublic = ({ totpEnabledAt, ...rest }: Row): SuperAdminAccount => ({ ...rest, twoFactorEnabled: totpEnabledAt !== null });

function checkPassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < SUPERADMIN_PASSWORD_MIN_LENGTH || password.length > 256) {
    throw new AppError(`La contraseña debe tener al menos ${SUPERADMIN_PASSWORD_MIN_LENGTH} caracteres.`, 400, 'WEAK_SECRET');
  }
  return password;
}

function checkName(name: unknown): string {
  if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 100) {
    throw new AppError('Indique el nombre y apellidos del técnico (2 a 100 caracteres).', 400, 'VALIDATION_ERROR');
  }
  return name.trim();
}

/** isSelf: la cuenta de quien consulta (la pantalla no ofrece acciones sobre ella). */
export async function listSuperAdmins(currentId: string): Promise<Array<SuperAdminAccount & { isSelf: boolean }>> {
  const rows = await prisma.superAdmin.findMany({ select: PUBLIC_SELECT, orderBy: [{ isActive: 'desc' }, { username: 'asc' }] });
  return rows.map(r => ({ ...toPublic(r), isSelf: r.id === currentId }));
}

/** Alta: la contraseña la elige quien crea la cuenta, así que el técnico debe cambiarla en su primer acceso (H-1). */
export async function createSuperAdmin(input: { username: unknown; name: unknown; password: unknown }, actor: string): Promise<SuperAdminAccount> {
  if (typeof input.username !== 'string' || !USERNAME_RE.test(input.username)) {
    throw new AppError('El usuario debe tener de 3 a 64 caracteres: letras, números, punto, guion o guion bajo.', 400, 'VALIDATION_ERROR');
  }
  const username = input.username;
  const name = checkName(input.name);
  const password = checkPassword(input.password);
  if (await prisma.superAdmin.findUnique({ where: { username }, select: { id: true } })) {
    throw new AppError('Ya existe una cuenta SuperAdmin con ese usuario.', 409, 'SUPERADMIN_USERNAME_TAKEN');
  }
  const row = await prisma.superAdmin.create({
    data: { username, name, password: await bcrypt.hash(password, 10), mustChangeSecret: true },
    select: PUBLIC_SELECT,
  });
  await auditGlobal({ eventType: 'SECRET_CHANGED', operatorId: actor, description: `Cuenta SuperAdmin creada: ${username} (${name}).` });
  return toPublic(row);
}

/**
 * Cambios sobre OTRA cuenta: activar o desactivar, nombre, contraseña nueva (debe cambiarla al entrar) y quitar la
 * verificación en dos pasos (para quien perdió el móvil y sus códigos de respaldo).
 */
export async function updateSuperAdmin(
  id: string,
  input: { name?: unknown; isActive?: unknown; password?: unknown; resetTwoFactor?: unknown },
  actor: { id: string; operatorId: string },
): Promise<SuperAdminAccount> {
  if (id === actor.id) {
    throw new AppError('No puede modificar su propia cuenta desde aquí: use «Seguridad» para su contraseña y su verificación en dos pasos.', 409, 'SUPERADMIN_SELF');
  }
  const current = await prisma.superAdmin.findUnique({ where: { id }, select: { username: true, isActive: true } });
  if (!current) throw new AppError('Cuenta SuperAdmin no encontrada.', 404, 'SUPERADMIN_NOT_FOUND');

  const changes: string[] = [];
  const data: { name?: string; isActive?: boolean; password?: string; mustChangeSecret?: boolean; failedAttempts?: number; lockedUntil?: null } = {};
  if (input.name !== undefined) {
    data.name = checkName(input.name);
    changes.push('nombre');
  }
  if (input.isActive !== undefined) {
    if (typeof input.isActive !== 'boolean') throw new AppError('isActive debe ser true o false.', 400, 'VALIDATION_ERROR');
    if (!input.isActive && current.isActive && (await prisma.superAdmin.count({ where: { isActive: true } })) <= 1) {
      throw new AppError('No se puede desactivar la última cuenta SuperAdmin activa.', 409, 'SUPERADMIN_LAST_ACTIVE');
    }
    data.isActive = input.isActive;
    changes.push(input.isActive ? 'activada' : 'desactivada');
  }
  if (input.password !== undefined) {
    data.password = await bcrypt.hash(checkPassword(input.password), 10);
    data.mustChangeSecret = true;
    data.failedAttempts = 0;
    data.lockedUntil = null;
    changes.push('contraseña restablecida');
  }
  if (input.resetTwoFactor === true) changes.push('verificación en dos pasos quitada');
  if (changes.length === 0) throw new AppError('No hay ningún cambio.', 400, 'VALIDATION_ERROR');

  if (Object.keys(data).length > 0) await prisma.superAdmin.update({ where: { id }, data });
  if (input.resetTwoFactor === true) await disableTwoFactor('superAdmin', id);

  const secret = input.password !== undefined || input.resetTwoFactor === true;
  await auditGlobal({
    eventType: secret ? 'SECRET_CHANGED' : 'SETTING_CHANGED',
    operatorId: actor.operatorId,
    description: `Cuenta SuperAdmin ${current.username}: ${changes.join(', ')}.`,
  });
  return toPublic(await prisma.superAdmin.findUniqueOrThrow({ where: { id }, select: PUBLIC_SELECT }));
}
