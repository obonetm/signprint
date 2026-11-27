import { isAdmin2faRequired } from '../services/two-factor.service';
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { SUPERADMIN_JWT_SECRET } from '../config';
import prisma from '../lib/prisma';
import { respondMustChangeSecret } from './check-role';
import { ROLES } from '../constants';
import { isSuperAdminTokenClaims } from '../types/auth';

/**
 * Middleware para rutas de SuperAdministrador.
 * Verifica la firma con un secreto distinto para evitar contaminación de tokens locales y comprueba
 * en la BD que la cuenta sigue existiendo y no tiene pendiente el cambio de contraseña inicial (H-1).
 */
function superAdminGuard(allowPendingSecretChange: boolean) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Falta el token de SuperAdministrador' });
      return;
    }

    let decoded: unknown;
    try {
      const token = authHeader.split(' ')[1];
      decoded = jwt.verify(token, SUPERADMIN_JWT_SECRET, {
        algorithms: ['HS256'],
        issuer: 'clinical-print-sign-auth',
        audience: 'clinical-print-sign-tablet'
      });
    } catch {
      res.status(401).json({ error: 'Token de SuperAdministrador inválido o expirado' });
      return;
    }

    if (!isSuperAdminTokenClaims(decoded) || decoded.role !== ROLES.SUPERADMIN) {
      res.status(403).json({ error: 'Acceso denegado: Rol no válido para SuperAdministrador' });
      return;
    }

    // Express 4 no captura rechazos de middlewares async: un fallo de BD se trata como no autorizado
    const admin = await prisma.superAdmin.findUnique({ where: { id: decoded.userId }, select: { id: true, mustChangeSecret: true, totpEnabledAt: true } }).catch(() => null);
    if (!admin) {
      res.status(401).json({ error: 'SuperAdministrador no encontrado.' });
      return;
    }
    if (admin.mustChangeSecret && !allowPendingSecretChange) {
      respondMustChangeSecret(res);
      return;
    }

    // E2: con ADMIN_2FA_REQUIRED, sin verificación en dos pasos solo puede activarla (rutas de alta)
    if (!admin.totpEnabledAt && isAdmin2faRequired() && !allowPendingSecretChange) {
      res.status(403).json({ error: 'Active la verificación en dos pasos para continuar.', code: 'TOTP_ENROLLMENT_REQUIRED' });
      return;
    }

    // Adjuntar info
    req.currentUser = { id: decoded.userId, role: ROLES.SUPERADMIN, name: decoded.name };

    next();
  };
}

export const requireSuperAdmin = superAdminGuard(false);
/** Solo para el cambio de contraseña: admite la cuenta con la contraseña inicial pendiente de cambio. */
export const requireSuperAdminAllowingPendingChange = superAdminGuard(true);
