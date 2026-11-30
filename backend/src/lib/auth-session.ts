import { runAsSystem } from './tenant-context';
import jwt from 'jsonwebtoken';
import type { Response } from 'express';
import prisma from './prisma';
import { JWT_SECRET, SUPERADMIN_JWT_SECRET } from '../config';
import { MUST_CHANGE_SECRET_CODE, MUST_CHANGE_SECRET_MESSAGE, ROLES } from '../constants';
import { isAdmin2faRequired } from '../services/two-factor.service';
import { isSuperAdminTokenClaims, isUserTokenClaims, type SuperAdminTokenClaims, type UserTokenClaims } from '../types/auth';

/**
 * Reglas de sesión comunes a todos los puntos de entrada (AUDITORIA fase 6, DUP-1): checkRole,
 * requireGlobalAdmin, requireSuperAdmin, requireDeviceOrUser y el socket. Antes cada uno las repetía y ya
 * divergían (el socket no exigía TOTP al SuperAdmin; requireDeviceOrUser no comprobaba su cuenta en la BD).
 */

export const JWT_ISSUER = 'clinicsign-auth';
export const JWT_AUDIENCE = 'clinicsign-tablet';
const VERIFY_OPTS: jwt.VerifyOptions = { algorithms: ['HS256'], issuer: JWT_ISSUER, audience: JWT_AUDIENCE };

/** Claims de un token de profesional válido (firma, emisor, audiencia y forma), o null. */
export function verifyUserToken(token: string): (UserTokenClaims & jwt.JwtPayload) | null {
  try {
    const decoded = jwt.verify(token, JWT_SECRET, VERIFY_OPTS);
    return isUserTokenClaims(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

/**
 * ADR-0016: token de profesional que viaja DENTRO de un sobre sellado de la cola sin conexión. Se comprueban firma,
 * emisor, audiencia y forma, pero no la caducidad: la firma se hizo con esa sesión válida y puede llegar horas después.
 * Quien llama debe limitar la antigüedad (`iat`) con OFFLINE_SIGNATURE_MAX_HOURS. Nunca usar para una petición normal.
 */
export function verifySealedUserToken(token: string): (UserTokenClaims & jwt.JwtPayload) | null {
  try {
    const decoded = jwt.verify(token, JWT_SECRET, { ...VERIFY_OPTS, ignoreExpiration: true });
    return isUserTokenClaims(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

/**
 * Lectura de un token de SuperAdmin: `invalid` si la firma (con su secreto), el emisor, la audiencia o la caducidad no
 * son válidos; `wrong-role` si está bien firmado pero no es de SuperAdmin (requireSuperAdmin responde 403 en lugar de
 * 401). Única verificación del token de SuperAdmin: la usan requireSuperAdmin y, por verifySuperAdminToken, el resto.
 */
export type SuperAdminTokenCheck =
  | { status: 'ok'; claims: SuperAdminTokenClaims & jwt.JwtPayload }
  | { status: 'invalid' }
  | { status: 'wrong-role' };

export function checkSuperAdminToken(token: string): SuperAdminTokenCheck {
  let decoded: string | jwt.JwtPayload;
  try {
    decoded = jwt.verify(token, SUPERADMIN_JWT_SECRET, VERIFY_OPTS);
  } catch {
    return { status: 'invalid' };
  }
  return isSuperAdminTokenClaims(decoded) && decoded.role === ROLES.SUPERADMIN
    ? { status: 'ok', claims: decoded }
    : { status: 'wrong-role' };
}

/** Claims de un token de SuperAdmin válido (firmado con su secreto y con rol SUPERADMIN), o null. */
export function verifySuperAdminToken(token: string): (SuperAdminTokenClaims & jwt.JwtPayload) | null {
  const check = checkSuperAdminToken(token);
  return check.status === 'ok' ? check.claims : null;
}

/** Token del encabezado `Authorization: Bearer …`, o null. */
export function bearerToken(header: string | undefined): string | null {
  return header?.startsWith('Bearer ') ? header.slice(7) || null : null;
}

/** Excepciones a las reglas que solo admiten las rutas que sirven para resolver la situación. */
export interface GateOptions {
  /** H-1: la cuenta tiene pendiente el cambio del secreto inicial (rutas para cambiarlo y cerrar sesión). */
  allowPendingSecretChange?: boolean;
  /** E2: el 2FA es obligatorio y la cuenta aún no lo tiene (rutas para activarlo y cerrar sesión). */
  allowTotpEnrollment?: boolean;
}

/** Motivo por el que una sesión no puede usarse. `code` es el que reconoce el frontend. */
export interface GateFailure {
  status: 401 | 403;
  error: string;
  code?: string;
}

const TOTP_REQUIRED_CODE = 'TOTP_ENROLLMENT_REQUIRED';

/** Cambio de secreto pendiente y 2FA obligatorio sin activar: mismas reglas para profesionales IT y SuperAdmin. */
function accountGates(
  account: { mustChangeSecret: boolean; totpEnabledAt: Date | null },
  subjectToTotp: boolean,
  totpMessage: string,
  opts: GateOptions,
): GateFailure | null {
  if (account.mustChangeSecret && !opts.allowPendingSecretChange) {
    return { status: 403, error: MUST_CHANGE_SECRET_MESSAGE, code: MUST_CHANGE_SECRET_CODE };
  }
  if (subjectToTotp && !account.totpEnabledAt && isAdmin2faRequired() && !opts.allowTotpEnrollment) {
    return { status: 403, error: totpMessage, code: TOTP_REQUIRED_CODE };
  }
  return null;
}

/** Reglas de la cuenta de un profesional ya cargada de la BD (el 2FA obligatorio solo afecta a IT). */
export function userGates(user: { role: string; mustChangeSecret: boolean; totpEnabledAt: Date | null }, opts: GateOptions = {}): GateFailure | null {
  return accountGates(user, user.role === ROLES.IT, 'Active la verificación en dos pasos (Configuración → Seguridad) para continuar.', opts);
}

/** La sesión no se cerró en el servidor después de emitir el token (logout o cambio de PIN, M5-b). */
export function sessionStillOpen(claims: UserTokenClaims, user: { tokenVersion: number }): boolean {
  return claims.tv === user.tokenVersion;
}

/**
 * Comprueba en la BD la cuenta de un token de SuperAdmin: que siga existiendo (el token dura 8 h) y sus reglas.
 * Un fallo de la BD se trata como no autorizado (Express 4 no captura rechazos de middlewares async).
 */
export async function checkSuperAdminAccount(claims: SuperAdminTokenClaims, opts: GateOptions = {}): Promise<GateFailure | null> {
  // La tabla SuperAdmin es global: se consulta como app_superadmin aunque la petición sea de un departamento
  const admin = await runAsSystem('cuenta de SuperAdmin', () => prisma.superAdmin.findUnique({
    where: { id: claims.userId },
    select: { mustChangeSecret: true, totpEnabledAt: true, isActive: true },
  })).catch(() => null);
  // ADR-0018: una cuenta desactivada pierde sus sesiones en la siguiente petición
  if (!admin || !admin.isActive) return { status: 401, error: 'SuperAdministrador no encontrado o desactivado.' };
  return accountGates(admin, true, 'Active la verificación en dos pasos para continuar.', opts);
}

export function sendGateFailure(res: Response, failure: GateFailure): void {
  res.status(failure.status).json({ error: failure.error, ...(failure.code ? { code: failure.code } : {}) });
}
