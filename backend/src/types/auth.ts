import type { JwtPayload } from 'jsonwebtoken';
import { prop } from '../utils/unknown';

/**
 * Contenido de los JWT de sesión (Q2) y del usuario que los middlewares dejan en `req.currentUser`.
 * `jwt.verify` devuelve `string | JwtPayload`: los guardas comprueban la forma antes de usar los campos.
 */

/** Sesión de un profesional (user.controller → signUserToken). `tv`: versión de sesión (M5-b). */
export interface UserTokenClaims {
  userId: string;
  operatorId: string;
  role: string;
  tenantId: string;
  tv?: number;
}

/** Sesión de la administración global (superadmin.controller → signSuperAdminToken). */
export interface SuperAdminTokenClaims {
  userId: string;
  role: string;
  name: string;
}

/** Quien hace la petición: un profesional del departamento o el SuperAdmin (propio o impersonando). */
export interface CurrentUser {
  id: string;
  role: string;
  name: string;
  operatorId?: string;
  tenantId?: string;
}

const field = prop;

export function isUserTokenClaims(value: unknown): value is UserTokenClaims & JwtPayload {
  return typeof field(value, 'userId') === 'string'
    && typeof field(value, 'tenantId') === 'string'
    && typeof field(value, 'role') === 'string'
    && ['number', 'undefined'].includes(typeof field(value, 'tv'));
}

export function isSuperAdminTokenClaims(value: unknown): value is SuperAdminTokenClaims & JwtPayload {
  return typeof field(value, 'userId') === 'string'
    && typeof field(value, 'role') === 'string'
    && typeof field(value, 'name') === 'string';
}
