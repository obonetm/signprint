import jwt from 'jsonwebtoken';
import type { Server, Socket } from 'socket.io';
import { JWT_SECRET, SUPERADMIN_JWT_SECRET } from '../config';
import { tenantRoom, ROLES } from '../constants';
import prisma from '../lib/prisma';
import { logger } from '../lib/logger';
import { isSuperAdminTokenClaims, isUserTokenClaims } from '../types/auth';

const ISSUER = 'clinical-print-sign-auth';
const AUDIENCE = 'clinical-print-sign-tablet';
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** Los mensajes empiezan por AUTH_: el cliente los reconoce y no reintenta en bucle. */
function authError(code: string, message: string): Error {
  return Object.assign(new Error(`${code}: ${message}`), { data: { code } });
}

/**
 * Autentica el handshake con el JWT de sesión (socket.handshake.auth.token). El departamento sale
 * del TOKEN, nunca de lo que diga el cliente: no se puede entrar en la sala de otro departamento.
 * Un SuperAdmin entra en la sala del departamento que impersona (auth.impersonateTenantId).
 */
export async function authenticateSocket(socket: Socket, next: (err?: Error) => void): Promise<void> {
  const auth = (socket.handshake.auth ?? {}) as { token?: unknown; tenantId?: unknown; impersonateTenantId?: unknown };

  if (typeof auth.token !== 'string' || auth.token.length === 0) {
    return next(authError('AUTH_REQUIRED', 'Falta el token de sesión.'));
  }

  try {
    let tenantId: string | undefined;
    let exp: number | undefined;

    // 1. Token de profesional
    try {
      const decoded = jwt.verify(auth.token, JWT_SECRET, { algorithms: ['HS256'], issuer: ISSUER, audience: AUDIENCE });
      if (!isUserTokenClaims(decoded)) throw new Error('No es un token de profesional');

      // Se re-valida contra la BD: el usuario sigue existiendo y su departamento está activo
      const user = await prisma.user.findFirst({
        where: { id: decoded.userId, tenantId: decoded.tenantId },
        select: { id: true, tokenVersion: true, mustChangeSecret: true, tenant: { select: { isActive: true } } },
      });
      // tv distinta: la sesión se cerró en el servidor (logout o cambio de PIN)
      if (!user || !user.tenant.isActive || decoded.tv !== user.tokenVersion) {
        return next(authError('AUTH_INVALID', 'Sesión no válida.'));
      }
      // H-1: con el PIN pendiente de cambio no se reciben eventos del departamento
      if (user.mustChangeSecret) {
        return next(authError('AUTH_MUST_CHANGE_SECRET', 'Debe cambiar su PIN antes de continuar.'));
      }
      tenantId = decoded.tenantId;
      exp = decoded.exp;
    } catch {
      // 2. Token de SuperAdmin impersonando un departamento
      const sa = jwt.verify(auth.token, SUPERADMIN_JWT_SECRET, { algorithms: ['HS256'], issuer: ISSUER, audience: AUDIENCE });
      if (!isSuperAdminTokenClaims(sa) || sa.role !== ROLES.SUPERADMIN || typeof auth.impersonateTenantId !== 'string') {
        return next(authError('AUTH_INVALID', 'Sesión no válida.'));
      }
      const [admin, tenant] = await Promise.all([
        prisma.superAdmin.findUnique({ where: { id: sa.userId }, select: { id: true, mustChangeSecret: true } }),
        prisma.tenant.findUnique({ where: { id: auth.impersonateTenantId }, select: { id: true, isActive: true } }),
      ]);
      if (!admin || !tenant?.isActive) {
        return next(authError('AUTH_INVALID', 'Sesión no válida.'));
      }
      if (admin.mustChangeSecret) {
        return next(authError('AUTH_MUST_CHANGE_SECRET', 'Debe cambiar su contraseña antes de continuar.'));
      }
      tenantId = tenant.id;
      exp = sa.exp;
    }

    // Si el cliente declara un departamento, debe coincidir con el del token
    if (auth.tenantId !== undefined && auth.tenantId !== tenantId) {
      return next(authError('AUTH_FORBIDDEN', 'El token no pertenece a este departamento.'));
    }

    socket.data.tenantId = tenantId;

    // La conexión no sobrevive a la caducidad del token
    if (exp) {
      const timer = setTimeout(() => socket.disconnect(true), Math.min(Math.max(exp * 1000 - Date.now(), 0), MAX_TIMEOUT_MS));
      socket.once('disconnect', () => clearTimeout(timer));
    }
    next();
  } catch {
    next(authError('AUTH_INVALID', 'Token inválido o expirado.'));
  }
}

/** Registra la autenticación y la suscripción a la sala del departamento. */
export function registerSocketHandlers(io: Server): void {
  io.use((socket, next) => { void authenticateSocket(socket, next); });

  io.on('connection', (socket) => {
    const room = tenantRoom(socket.data.tenantId);
    socket.join(room);
    logger.debug(`[Socket] Cliente conectado a la sala: ${room}`);

    socket.on('disconnect', () => {
      logger.debug(`[Socket] Cliente desconectado de la sala: ${room}`);
    });
  });
}
