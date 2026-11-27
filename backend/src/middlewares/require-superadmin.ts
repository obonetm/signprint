import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { SUPERADMIN_JWT_SECRET } from '../config';
import { ROLES } from '../constants';
import { isSuperAdminTokenClaims } from '../types/auth';
import { JWT_AUDIENCE, JWT_ISSUER, bearerToken, checkSuperAdminAccount, sendGateFailure, type GateOptions } from '../lib/auth-session';

/**
 * Middleware para rutas de SuperAdministrador.
 * Verifica la firma con un secreto distinto para evitar contaminación de tokens locales y comprueba
 * en la BD la cuenta con las reglas comunes (lib/auth-session): que siga existiendo, sin la contraseña
 * inicial pendiente (H-1) y con TOTP si es obligatorio (E2), salvo las excepciones que admita la ruta.
 */
function superAdminGuard(options: GateOptions) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const token = bearerToken(req.headers.authorization);
    if (!token) {
      res.status(401).json({ error: 'Falta el token de SuperAdministrador' });
      return;
    }

    let decoded: unknown;
    try {
      decoded = jwt.verify(token, SUPERADMIN_JWT_SECRET, { algorithms: ['HS256'], issuer: JWT_ISSUER, audience: JWT_AUDIENCE });
    } catch {
      res.status(401).json({ error: 'Token de SuperAdministrador inválido o expirado' });
      return;
    }
    // Firma válida pero sin el rol: 403 (distinto de un token inválido)
    if (!isSuperAdminTokenClaims(decoded) || decoded.role !== ROLES.SUPERADMIN) {
      res.status(403).json({ error: 'Acceso denegado: Rol no válido para SuperAdministrador' });
      return;
    }

    const failure = await checkSuperAdminAccount(decoded, options);
    if (failure) {
      sendGateFailure(res, failure);
      return;
    }

    req.currentUser = { id: decoded.userId, role: ROLES.SUPERADMIN, name: decoded.name };
    next();
  };
}

export const requireSuperAdmin = superAdminGuard({});
/**
 * Rutas para resolver la situación de la cuenta: cambiar la contraseña inicial y activar el TOTP. Admiten la
 * contraseña pendiente de cambio y el TOTP aún sin activar (antes una sola opción cubría las dos cosas).
 */
export const requireSuperAdminAllowingPendingChange = superAdminGuard({ allowPendingSecretChange: true, allowTotpEnrollment: true });
