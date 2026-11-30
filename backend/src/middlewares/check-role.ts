import { Request, Response, NextFunction } from 'express';
import prisma from '../lib/prisma';
import { audit } from '../services/audit.service';
import { MUST_CHANGE_SECRET_CODE, MUST_CHANGE_SECRET_MESSAGE, ROLES } from '../constants';
import { logger } from '../lib/logger';
import {
  bearerToken, checkSuperAdminAccount, sendGateFailure, sessionStillOpen, userGates, verifySuperAdminToken, verifyUserToken,
  type GateOptions,
} from '../lib/auth-session';

/** allowPendingSecretChange (H-1) y allowTotpEnrollment (E2): ver GateOptions en lib/auth-session. */
export type CheckRoleOptions = GateOptions;

export function respondMustChangeSecret(res: Response): void {
  res.status(403).json({ error: MUST_CHANGE_SECRET_MESSAGE, code: MUST_CHANGE_SECRET_CODE });
}

export function checkRole(roles: readonly string[], options: CheckRoleOptions = {}) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const token = bearerToken(req.headers.authorization);
    if (!token) {
      res.status(401).json({ error: 'No autorizado: falta el token Bearer' });
      return;
    }

    try {
      // ── Impersonación de SuperAdmin ──
      // El token del SuperAdmin se firma con otro secreto, así que no pasaría la verificación normal.
      // Si trae X-Impersonate-Tenant-Id y es un token de SuperAdmin válido, actúa como IT de ese departamento.
      const impersonateTenantId = req.headers['x-impersonate-tenant-id'];
      const superAdmin = impersonateTenantId ? verifySuperAdminToken(token) : null;
      if (superAdmin) {
        if (!req.tenantId || impersonateTenantId !== req.tenantId) {
          res.status(403).json({ error: 'El departamento impersonado no coincide con la petición.' });
          return;
        }
        // Debe seguir existiendo, sin la contraseña inicial pendiente (H-1) y con TOTP si es obligatorio (E2):
        // impersonar nunca admite las excepciones de las rutas de alta
        const failure = await checkSuperAdminAccount(superAdmin);
        if (failure) {
          sendGateFailure(res, failure);
          return;
        }
        if (!roles.includes(ROLES.IT)) {
          res.status(403).json({ error: 'La impersonación solo concede privilegios IT; esta acción requiere otro rol.' });
          return;
        }
        req.currentUser = { id: 'superadmin', role: ROLES.IT, name: `SuperAdmin - ${superAdmin.name}` };
        req.operatorId = `SUPERADMIN:${superAdmin.name}`;
        req.authenticatedAt = superAdmin.iat;
        await audit({
          tenantId: req.tenantId,
          eventType: 'IMPERSONATION',
          operatorId: req.operatorId,
          description: `Acceso de SuperAdmin como IT: ${req.method} ${req.originalUrl.split('?')[0]}`,
        });
        next();
        return;
      }

      const decoded = verifyUserToken(token);
      if (!decoded) {
        res.status(401).json({ error: 'Token inválido o expirado' });
        return;
      }

      const tenantId = req.tenantId;
      if (!tenantId) {
        res.status(500).json({ error: 'Contexto de tenant no encontrado en la petición.' });
        return;
      }

      if (decoded.tenantId !== tenantId) {
        res.status(403).json({ error: 'El token no pertenece a este departamento.' });
        return;
      }

      // Verificamos si el profesional aún existe y tiene el rol en ESTE departamento
      const user = await prisma.user.findFirst({ 
        where: { 
          id: decoded.userId,
          tenantId: tenantId
        },
        include: {
          tenant: { select: { isActive: true } }
        }
      });

      if (!user || !user.tenant.isActive) {
        res.status(401).json({ error: 'Profesional no encontrado o departamento suspendido' });
        return;
      }

      // Sesión cerrada en el servidor (logout o cambio de PIN) después de emitir el token
      if (!sessionStillOpen(decoded, user)) {
        res.status(401).json({ error: 'La sesión ha finalizado. Inicie sesión de nuevo.' });
        return;
      }

      // H-1: PIN pendiente de cambio · E2: IT sin el 2FA obligatorio (cada ruta indica qué excepción admite)
      const failure = userGates(user, options);
      if (failure) {
        sendGateFailure(res, failure);
        return;
      }

      if (!roles.includes(user.role)) {
        res.status(403).json({
          error: `Acceso denegado: se requiere uno de los roles [${roles.join(', ')}], pero el profesional tiene '${user.role}'`
        });
        return;
      }

      // Adjuntar usuario al request para uso posterior en controladores
      req.currentUser = user;
      
      // Operador de la sesión: los controladores y la auditoría lo toman de aquí, nunca del cuerpo ni de una cabecera
      req.operatorId = user.operatorId;
      req.authenticatedAt = decoded.iat;

      next();
    } catch (err) {
      logger.warn({ err }, '[checkRole] Error al verificar token');
      res.status(401).json({ error: 'Token inválido o expirado' });
    }
  };
}

