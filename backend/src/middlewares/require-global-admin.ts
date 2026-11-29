import { runAsSystem } from '../lib/tenant-context';
import { Request, Response, NextFunction } from 'express';
import { DEFAULT_TENANT_SLUG, ROLES } from '../constants';
import prisma from '../lib/prisma';
import {
  bearerToken, checkSuperAdminAccount, sendGateFailure, sessionStillOpen, userGates, verifySuperAdminToken, verifyUserToken,
} from '../lib/auth-session';

/**
 * Para operaciones que afectan a TODA la plataforma (alta/baja/edición de departamentos y gestión
 * de usuarios de cualquier departamento). Solo las puede hacer:
 *   - un SuperAdmin, o
 *   - un perfil IT del departamento por defecto (departamento-it).
 * Un IT de un departamento cualquiera NO: solo administra el suyo.
 * Las reglas de la cuenta (secreto pendiente, 2FA) son las de lib/auth-session, sin excepciones.
 */
export const requireGlobalAdmin = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const token = bearerToken(req.headers.authorization);
  if (!token) {
    res.status(401).json({ error: 'Acceso denegado: falta el token Bearer' });
    return;
  }

  try {
    // 1. SuperAdmin (secreto propio)
    const sa = verifySuperAdminToken(token);
    if (sa) {
      const failure = await checkSuperAdminAccount(sa);
      if (failure) {
        sendGateFailure(res, failure);
        return;
      }
      req.currentUser = { id: sa.userId, role: ROLES.SUPERADMIN, name: sa.name };
      req.operatorId = `SUPERADMIN:${sa.name}`;
      // La administración global cruza departamentos por diseño: rol app_superadmin (ADR-0011)
      runAsSystem('administración global (SuperAdmin)', next);
      return;
    }

    // 2. IT del departamento por defecto
    const decoded = verifyUserToken(token);
    if (!decoded) {
      // Firma no válida o caducada (401); un token de otro tipo bien firmado no llega aquí
      res.status(401).json({ error: 'Token inválido o expirado' });
      return;
    }
    if (decoded.role !== ROLES.IT) {
      res.status(403).json({ error: 'Acceso denegado: se requieren privilegios de administración global.' });
      return;
    }

    // Se re-valida contra la BD (rol y departamento actuales, no los del token)
    const user = await runAsSystem('validar IT global', () => prisma.user.findFirst({
      where: { id: decoded.userId },
      include: { tenant: { select: { slug: true, isActive: true } } },
    }));

    if (!user || user.role !== ROLES.IT || !user.tenant.isActive || user.tenant.slug !== DEFAULT_TENANT_SLUG) {
      res.status(403).json({ error: 'Acceso denegado: solo el departamento de IT por defecto o un SuperAdmin pueden administrar la plataforma.' });
      return;
    }
    // Sesión cerrada en el servidor (logout o cambio de PIN)
    if (!sessionStillOpen(decoded, user)) {
      res.status(401).json({ error: 'La sesión ha finalizado. Inicie sesión de nuevo.' });
      return;
    }
    const failure = userGates(user);
    if (failure) {
      sendGateFailure(res, failure);
      return;
    }

    req.currentUser = user;
    req.tenantId = user.tenantId;
    req.operatorId = user.operatorId;
    runAsSystem('administración global (IT del departamento por defecto)', next);
  } catch {
    res.status(401).json({ error: 'Token inválido o expirado' });
  }
};
