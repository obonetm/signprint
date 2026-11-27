import { isAdmin2faRequired } from '../services/two-factor.service';
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import prisma from '../lib/prisma';
import { JWT_SECRET, SUPERADMIN_JWT_SECRET } from '../config';
import { verifyAgentKey } from '../services/agent-key.service';
import { audit } from '../services/audit.service';
import { MUST_CHANGE_SECRET_CODE, MUST_CHANGE_SECRET_MESSAGE, ROLES } from '../constants';
import { logger } from '../lib/logger';
import { isSuperAdminTokenClaims, isUserTokenClaims } from '../types/auth';

export interface CheckRoleOptions {
  /** H-1: la ruta sigue disponible aunque la cuenta tenga pendiente el cambio de secreto (cambiarlo, cerrar sesión). */
  allowPendingSecretChange?: boolean;
  /** E2: la ruta sigue disponible aunque la cuenta deba activar antes la verificación en dos pasos. */
  allowTotpEnrollment?: boolean;
}

export function respondMustChangeSecret(res: Response): void {
  res.status(403).json({ error: MUST_CHANGE_SECRET_MESSAGE, code: MUST_CHANGE_SECRET_CODE });
}

export function checkRole(roles: readonly string[], options: CheckRoleOptions = {}) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'No autorizado: falta el token Bearer' });
      return;
    }

    const token = authHeader.split(' ')[1];

    try {
      // ── Impersonación de SuperAdmin ──
      // El token del SuperAdmin se firma con otro secreto, así que no pasaría la verificación normal.
      // Si trae X-Impersonate-Tenant-Id y es un token de SuperAdmin válido, actúa como IT de ese departamento.
      const impersonateTenantId = req.headers['x-impersonate-tenant-id'];
      if (impersonateTenantId) {
        let superAdmin: unknown = null;
        try {
          superAdmin = jwt.verify(token, SUPERADMIN_JWT_SECRET, {
            algorithms: ['HS256'],
            issuer: 'clinical-print-sign-auth',
            audience: 'clinical-print-sign-tablet'
          });
        } catch {
          // No es un token de SuperAdmin: se evalúa como token de profesional más abajo
        }

        if (isSuperAdminTokenClaims(superAdmin) && superAdmin.role === ROLES.SUPERADMIN) {
          if (!req.tenantId || impersonateTenantId !== req.tenantId) {
            res.status(403).json({ error: 'El departamento impersonado no coincide con la petición.' });
            return;
          }
          // El SuperAdmin debe seguir existiendo (el token dura 8 h)
          const stillExists = await prisma.superAdmin.findUnique({ where: { id: superAdmin.userId }, select: { id: true, mustChangeSecret: true, totpEnabledAt: true } });
          if (!stillExists) {
            res.status(401).json({ error: 'SuperAdministrador no encontrado.' });
            return;
          }
          // Con la contraseña inicial pendiente de cambio no se impersona ningún departamento (H-1)
          if (stillExists.mustChangeSecret) {
            respondMustChangeSecret(res);
            return;
          }
          if (!stillExists.totpEnabledAt && isAdmin2faRequired()) {
            res.status(403).json({ error: 'Active la verificación en dos pasos para continuar.', code: 'TOTP_ENROLLMENT_REQUIRED' });
            return;
          }
          if (!roles.includes(ROLES.IT)) {
            res.status(403).json({ error: 'La impersonación solo concede privilegios IT; esta acción requiere otro rol.' });
            return;
          }
          req.currentUser = { id: 'superadmin', role: ROLES.IT, name: `SuperAdmin - ${superAdmin.name}` };
          req.operatorId = `SUPERADMIN:${superAdmin.name}`;
          await audit({
            tenantId: req.tenantId,
            eventType: 'IMPERSONATION',
            operatorId: req.operatorId,
            description: `Acceso de SuperAdmin como IT: ${req.method} ${req.originalUrl.split('?')[0]}`,
          });
          next();
          return;
        }
      }

      const decoded = jwt.verify(token, JWT_SECRET, {
        algorithms: ['HS256'],
        issuer: 'clinical-print-sign-auth',
        audience: 'clinical-print-sign-tablet'
      });
      if (!isUserTokenClaims(decoded)) {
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
      if (decoded.tv !== user.tokenVersion) {
        res.status(401).json({ error: 'La sesión ha finalizado. Inicie sesión de nuevo.' });
        return;
      }

      // H-1: PIN inicial o asignado por IT: solo puede cambiarlo o cerrar sesión
      if (user.mustChangeSecret && !options.allowPendingSecretChange) {
        respondMustChangeSecret(res);
        return;
      }

      // E2: con ADMIN_2FA_REQUIRED, IT sin verificación en dos pasos solo puede activarla (o cerrar sesión)
      if (user.role === ROLES.IT && !user.totpEnabledAt && isAdmin2faRequired() && !options.allowTotpEnrollment) {
        res.status(403).json({ error: 'Active la verificación en dos pasos (Configuración → Seguridad) para continuar.', code: 'TOTP_ENROLLMENT_REQUIRED' });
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
      
      // Fallback para rutas legacy que usan el header X-Operator-Id internamente,
      // seteamos el operatorId en un custom prop por si acaso.
      req.operatorId = user.operatorId;

      next();
    } catch (err) {
      logger.warn({ err }, '[checkRole] Error al verificar token');
      res.status(401).json({ error: 'Token inválido o expirado' });
    }
  };
}

/**
 * Permite acceso al agente de ingesta local mediante API Key,
 * o exige token válido (y rol) si la petición viene de la tableta web.
 */
export function allowLocalhostOrAuth(roles: readonly string[]) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const agentToken = req.headers['x-local-agent-token'];

    // El agente de ingesta se autentica con la clave de SU departamento (generada por IT, ver
    // agent-key.service). No existe ningún secreto global ni valor por defecto.
    if (agentToken && req.tenantId && await verifyAgentKey(req.tenantId, agentToken)) {
      req.operatorId = 'INGESTA-LOCAL'; // Fallback para los logs
      next();
      return;
    }

    // Petición externa o token incorrecto, requerimos auth y rol delegando en checkRole
    const authMiddleware = checkRole(roles);
    await authMiddleware(req, res, next);
  };
}
