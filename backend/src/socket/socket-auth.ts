import { runAsSystem } from '../lib/tenant-context';
import type { Server, Socket } from 'socket.io';
import { MUST_CHANGE_SECRET_CODE, tenantRoom } from '../constants';
import prisma from '../lib/prisma';
import { logger } from '../lib/logger';
import { checkSuperAdminAccount, sessionStillOpen, userGates, verifySuperAdminToken, verifyUserToken, type GateFailure } from '../lib/auth-session';

const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** Los mensajes empiezan por AUTH_: el cliente los reconoce y no reintenta en bucle. */
function authError(code: string, message: string): Error {
  return Object.assign(new Error(`${code}: ${message}`), { data: { code } });
}

/** Regla de cuenta incumplida (lib/auth-session) → error del handshake con el código AUTH_ equivalente. */
function socketGateError(failure: GateFailure, mustChangeMessage: string): Error {
  return failure.code === MUST_CHANGE_SECRET_CODE
    ? authError('AUTH_MUST_CHANGE_SECRET', mustChangeMessage)
    : authError(`AUTH_${failure.code ?? 'INVALID'}`, failure.error);
}

/**
 * Autentica el handshake con el JWT de sesión (socket.handshake.auth.token). El departamento sale
 * del TOKEN, nunca de lo que diga el cliente: no se puede entrar en la sala de otro departamento.
 * Un SuperAdmin entra en la sala del departamento que impersona (auth.impersonateTenantId).
 */
async function authenticateSocketUnscoped(socket: Socket, next: (err?: Error) => void): Promise<void> {
  const auth = (socket.handshake.auth ?? {}) as { token?: unknown; tenantId?: unknown; impersonateTenantId?: unknown };

  if (typeof auth.token !== 'string' || auth.token.length === 0) {
    return next(authError('AUTH_REQUIRED', 'Falta el token de sesión.'));
  }

  try {
    let tenantId: string | undefined;
    let exp: number | undefined;

    const decoded = verifyUserToken(auth.token);
    if (decoded) {
      // 1. Token de profesional. Se re-valida contra la BD: el usuario sigue existiendo y su departamento está activo
      const user = await prisma.user.findFirst({
        where: { id: decoded.userId, tenantId: decoded.tenantId },
        select: { id: true, role: true, tokenVersion: true, mustChangeSecret: true, totpEnabledAt: true, tenant: { select: { isActive: true } } },
      });
      // tv distinta: la sesión se cerró en el servidor (logout o cambio de PIN)
      if (!user || !user.tenant.isActive || !sessionStillOpen(decoded, user)) {
        return next(authError('AUTH_INVALID', 'Sesión no válida.'));
      }
      // H-1: con el PIN pendiente de cambio no se reciben eventos del departamento. El 2FA pendiente de IT no
      // impide el socket: los eventos no llevan datos (L4) y el panel lo bloquea por HTTP mientras lo activa.
      const failure = userGates(user, { allowTotpEnrollment: true });
      if (failure) return next(socketGateError(failure, 'Debe cambiar su PIN antes de continuar.'));
      tenantId = decoded.tenantId;
      exp = decoded.exp;
    } else {
      // 2. Token de SuperAdmin impersonando un departamento: mismas reglas que checkRole al impersonar,
      // incluido el TOTP obligatorio (SEC-3: antes el socket no lo comprobaba)
      const sa = verifySuperAdminToken(auth.token);
      if (!sa || typeof auth.impersonateTenantId !== 'string') {
        return next(authError('AUTH_INVALID', 'Sesión no válida.'));
      }
      const [failure, tenant] = await Promise.all([
        checkSuperAdminAccount(sa),
        prisma.tenant.findUnique({ where: { id: auth.impersonateTenantId }, select: { id: true, isActive: true } }),
      ]);
      if (failure?.status === 401 || !tenant?.isActive) {
        return next(authError('AUTH_INVALID', 'Sesión no válida.'));
      }
      if (failure) return next(socketGateError(failure, 'Debe cambiar su contraseña antes de continuar.'));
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

/** Trabajo global (ADR-0011): se ejecuta con el rol app_superadmin. */
export const authenticateSocket: typeof authenticateSocketUnscoped = (...args) => runAsSystem('autenticar conexión de Socket.io', () => authenticateSocketUnscoped(...args));
