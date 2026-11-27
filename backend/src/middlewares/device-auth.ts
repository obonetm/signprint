import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { JWT_SECRET, SUPERADMIN_JWT_SECRET } from '../config';
import prisma from '../lib/prisma';
import { decodeDeviceToken } from '../services/device-token.service';
import { DEVICE_BLOCKED_MESSAGE, isTabletUsable } from '../services/device-registry.service';
import { respondMustChangeSecret } from './check-role';
import { ROLES } from '../constants';
import { isSuperAdminTokenClaims, isUserTokenClaims } from '../types/auth';

const ISSUER = 'clinical-print-sign-auth';
const AUDIENCE = 'clinical-print-sign-tablet';

/**
 * Para endpoints previos al login de profesional (listar operadores, enviar el PIN):
 * exige un token de dispositivo válido del departamento (X-Device-Token) o una sesión ya
 * iniciada en ese departamento. El `X-Tenant-Id` por sí solo no autentica a nadie.
 *
 * Deja en res.locals.authKind: 'device' (solo token de dispositivo) o 'user' (sesión).
 * Requiere que resolveTenant haya cargado req.tenant.
 */
export async function requireDeviceOrUser(req: Request, res: Response, next: NextFunction): Promise<void> {
  const tenant = req.tenant;
  if (!tenant) {
    res.status(500).json({ error: 'Contexto de departamento no encontrado.' });
    return;
  }

  const deviceToken = req.headers['x-device-token'];
  const decodedDevice = typeof deviceToken === 'string' ? decodeDeviceToken(deviceToken, tenant) : null;
  // C1: una tablet bloqueada o dada de baja en el inventario deja de contar como dispositivo del departamento.
  // Si no se puede consultar el inventario se falla en cerrado (como requireTabletDevice): nunca se deja pasar
  // una tablet que podría estar bloqueada.
  if (decodedDevice) {
    let usable: boolean;
    try {
      usable = await isTabletUsable(tenant.id, decodedDevice.tabletId);
    } catch {
      res.status(503).json({ error: 'No se pudo comprobar el estado de la tablet. Inténtelo de nuevo.', code: 'DEVICE_CHECK_UNAVAILABLE' });
      return;
    }
    if (!usable) {
      res.status(403).json({ error: DEVICE_BLOCKED_MESSAGE, code: 'DEVICE_BLOCKED' });
      return;
    }
  }
  const deviceOk = !!decodedDevice;
  // H-1: contraseña del departamento pendiente de cambio: la tablet no puede usarse todavía
  if (deviceOk && tenant.mustChangeSecret) {
    respondMustChangeSecret(res);
    return;
  }
  // La tablet envía siempre su token de dispositivo; si además hay una sesión válida, manda la sesión
  // (si no, GET /api/users devolvía la lista mínima sin roles y Configuración ocultaba las pestañas de IT).
  const deviceOnly = () => {
    res.locals.authKind = 'device';
    next();
  };

  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.split(' ')[1];
    let decoded: unknown = null;
    try {
      decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'], issuer: ISSUER, audience: AUDIENCE });
    } catch {
      // no es un token de profesional: puede ser de SuperAdmin
    }
    if (isUserTokenClaims(decoded) && decoded.tenantId === tenant.id) {
      // Una sesión cerrada en el servidor (logout o cambio de PIN) ya no cuenta (M5-b)
      // Express 4 no captura rechazos de middlewares async: un fallo de BD se trata como no autorizado
      const user = await prisma.user.findFirst({ where: { id: decoded.userId, tenantId: tenant.id }, select: { tokenVersion: true } }).catch(() => null);
      if (user && decoded.tv === user.tokenVersion) {
        res.locals.authKind = 'user';
        next();
        return;
      }
    }

    if (req.headers['x-impersonate-tenant-id'] === tenant.id) {
      try {
        const sa = jwt.verify(token, SUPERADMIN_JWT_SECRET, { algorithms: ['HS256'], issuer: ISSUER, audience: AUDIENCE });
        if (isSuperAdminTokenClaims(sa) && sa.role === ROLES.SUPERADMIN) {
          res.locals.authKind = 'user';
          next();
          return;
        }
      } catch {
        // token inválido
      }
    }
  }

  if (deviceOk) {
    deviceOnly();
    return;
  }
  res.status(401).json({ error: 'Dispositivo no autorizado. Inicie sesión en el departamento.' });
}

/**
 * H-2: exige el token de dispositivo de una tablet concreta (X-Device-Token con `tid`) y deja su
 * identidad en res.locals.tabletId. Va DESPUÉS de checkRole: la sesión del profesional no basta.
 */
export function requireTabletDevice(req: Request, res: Response, next: NextFunction): void {
  const tenant = req.tenant;
  if (!tenant) {
    res.status(500).json({ error: 'Contexto de departamento no encontrado.' });
    return;
  }
  const raw = req.headers['x-device-token'];
  const device = typeof raw === 'string' ? decodeDeviceToken(raw, tenant) : null;
  if (!device) {
    res.status(403).json({ error: 'Esta acción solo puede hacerse desde una tablet autorizada del departamento.', code: 'DEVICE_TOKEN_REQUIRED' });
    return;
  }
  if (!device.tabletId) {
    // Token emitido antes de H-2 (sin identidad de tablet): hay que volver a conectar la tablet
    res.status(403).json({ error: 'La tablet debe volver a conectarse al departamento.', code: 'DEVICE_REAUTH_REQUIRED' });
    return;
  }
  res.locals.tabletId = device.tabletId;
  // C1: tablet bloqueada o dada de baja en el inventario
  isTabletUsable(tenant.id, device.tabletId).then(usable => {
    if (!usable) { res.status(403).json({ error: DEVICE_BLOCKED_MESSAGE, code: 'DEVICE_BLOCKED' }); return; }
    next();
  }).catch(next);
}
