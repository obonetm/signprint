import { isAdmin2faRequired } from '../services/two-factor.service';
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { JWT_SECRET, SUPERADMIN_JWT_SECRET } from '../config';
import { DEFAULT_TENANT_SLUG, ROLES } from '../constants';
import prisma from '../lib/prisma';
import { respondMustChangeSecret } from './check-role';
import { isSuperAdminTokenClaims, isUserTokenClaims } from '../types/auth';

const ISSUER = 'clinical-print-sign-auth';
const AUDIENCE = 'clinical-print-sign-tablet';

/**
 * Para operaciones que afectan a TODA la plataforma (alta/baja/edición de departamentos y gestión
 * de usuarios de cualquier departamento). Solo las puede hacer:
 *   - un SuperAdmin, o
 *   - un perfil IT del departamento por defecto (departamento-it).
 * Un IT de un departamento cualquiera NO: solo administra el suyo.
 */
export const requireGlobalAdmin = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Acceso denegado: falta el token Bearer' });
    return;
  }
  const token = authHeader.split(' ')[1];

  try {
    // 1. SuperAdmin (secreto propio)
    try {
      const sa = jwt.verify(token, SUPERADMIN_JWT_SECRET, { algorithms: ['HS256'], issuer: ISSUER, audience: AUDIENCE });
      if (isSuperAdminTokenClaims(sa) && sa.role === ROLES.SUPERADMIN) {
        const exists = await prisma.superAdmin.findUnique({ where: { id: sa.userId }, select: { id: true, mustChangeSecret: true, totpEnabledAt: true } });
        if (!exists) {
          res.status(401).json({ error: 'SuperAdministrador no encontrado.' });
          return;
        }
        if (exists.mustChangeSecret) {
          respondMustChangeSecret(res);
          return;
        }
        if (!exists.totpEnabledAt && isAdmin2faRequired()) {
          res.status(403).json({ error: 'Active la verificación en dos pasos para continuar.', code: 'TOTP_ENROLLMENT_REQUIRED' });
          return;
        }
        req.currentUser = { id: sa.userId, role: ROLES.SUPERADMIN, name: sa.name };
        req.operatorId = `SUPERADMIN:${sa.name}`;
        next();
        return;
      }
    } catch {
      // no es token de SuperAdmin
    }

    // 2. IT del departamento por defecto
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'], issuer: ISSUER, audience: AUDIENCE });
    if (!isUserTokenClaims(decoded) || decoded.role !== ROLES.IT) {
      res.status(403).json({ error: 'Acceso denegado: se requieren privilegios de administración global.' });
      return;
    }

    // Se re-valida contra la BD (rol y departamento actuales, no los del token)
    const user = await prisma.user.findFirst({
      where: { id: decoded.userId },
      include: { tenant: { select: { slug: true, isActive: true } } },
    });

    if (!user || user.role !== ROLES.IT || !user.tenant.isActive || user.tenant.slug !== DEFAULT_TENANT_SLUG) {
      res.status(403).json({ error: 'Acceso denegado: solo el departamento de IT por defecto o un SuperAdmin pueden administrar la plataforma.' });
      return;
    }
    // Sesión cerrada en el servidor (logout o cambio de PIN) o PIN pendiente de cambio (H-1)
    if (decoded.tv !== user.tokenVersion) {
      res.status(401).json({ error: 'La sesión ha finalizado. Inicie sesión de nuevo.' });
      return;
    }
    if (user.mustChangeSecret) {
      respondMustChangeSecret(res);
      return;
    }
    if (!user.totpEnabledAt && isAdmin2faRequired()) {
      res.status(403).json({ error: 'Active la verificación en dos pasos (Configuración → Seguridad) para continuar.', code: 'TOTP_ENROLLMENT_REQUIRED' });
      return;
    }

    req.currentUser = user;
    req.tenantId = user.tenantId;
    req.operatorId = user.operatorId;
    next();
  } catch {
    res.status(401).json({ error: 'Token inválido o expirado' });
  }
};
