import { Request, Response } from 'express';
import { JWT_AUDIENCE, JWT_ISSUER } from '../lib/auth-session';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'crypto';
import { JWT_SECRET } from '../config';
import { UserService } from '../services/user.service';
import { sendError } from '../errors';
import { audit } from '../services/audit.service';
import { isValidPin, PIN_RULE_MESSAGE, ROLES } from '../constants';
import { burnDummyHash, lockRemainingMs, recordFailure, recordSuccess, respondLocked } from '../services/login-guard.service';
import { logger } from '../lib/logger';
import { checkSecondFactor } from '../services/two-factor.service';

/** E2: la petición trae la sesión vigente de este mismo profesional (reconfirmación del PIN, no un login nuevo). */
function isSameUserSession(req: Request, user: { id: string; tokenVersion: number }, tenantId: string): boolean {
  const auth = req.headers.authorization;
  if (!auth?.startsWith('Bearer ')) return false;
  try {
    const decoded = jwt.verify(auth.slice(7), JWT_SECRET, { algorithms: ['HS256'], issuer: JWT_ISSUER, audience: JWT_AUDIENCE }) as { userId?: string; tenantId?: string; tv?: number };
    return decoded.userId === user.id && decoded.tenantId === tenantId && decoded.tv === user.tokenVersion;
  } catch {
    return false;
  }
}

/** JWT de sesión del profesional. `tv`: versión de sesión; al cerrar sesión o cambiar el PIN deja de coincidir (M5-b). */
function signUserToken(user: { id: string; operatorId: string; role: string; tokenVersion: number }, tenantId: string): string {
  return jwt.sign(
    { userId: user.id, operatorId: user.operatorId, role: user.role, tenantId, tv: user.tokenVersion },
    JWT_SECRET,
    {
      expiresIn: '4h',
      jwtid: randomUUID(),
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE
    }
  );
}

// Helper para evitar duplicidad en manejo de errores
// GET /api/users
export async function getUsers(req: Request, res: Response): Promise<void> {
  try {
    const tenantId = req.tenantId;
    if (!tenantId) {
      res.status(400).json({ error: 'Contexto de departamento no encontrado' });
      return;
    }
    // Con solo token de dispositivo (pantalla de login) se devuelve lo mínimo: sin roles ni fechas
    const minimal = res.locals.authKind === 'device';
    const users = await UserService.getUsers(tenantId, minimal);
    res.json(users);
  } catch (error: unknown) {
    logger.error({ err: error }, '[User] Error al obtener profesionales');
    sendError(res, error, 'Error al obtener la lista de profesionales');
  }
}

// POST /api/users/login
export async function loginUser(req: Request, res: Response): Promise<void> {
  const { operatorId, pin } = req.body;
  const tenantId = req.tenantId;

  if (!operatorId || !pin) {
    res.status(400).json({ error: 'Falta identificador o pin' });
    return;
  }
  // Un PIN que no cumple la regla nunca puede ser correcto: se rechaza sin consultar la BD
  if (!isValidPin(String(pin))) {
    res.status(400).json({ error: PIN_RULE_MESSAGE, code: 'INVALID_PIN' });
    return;
  }

  try {
    const user = await UserService.getUserByTenantAndOperator(tenantId!, String(operatorId));

    // En un login fallido no hay token: el operador registrado es el identificador que se intentó
    const attempted = String(operatorId);

    // ADR-0018: un perfil desactivado (los IT anteriores) responde como uno inexistente
    if (!user || !user.isActive || user.role !== ROLES.PROFESSIONAL) {
      await burnDummyHash(String(pin)); // mismo coste que un usuario real: no revela qué cuentas existen
      await audit({ tenantId: tenantId!, eventType: 'LOGIN_FAILED', operatorId: attempted, description: user ? 'Login fallido: profesional desactivado.' : 'Login fallido: profesional inexistente.' });
      res.status(401).json({ error: 'Credenciales inválidas' });
      return;
    }

    const remaining = lockRemainingMs(user);
    if (remaining > 0) {
      await audit({ tenantId: tenantId!, eventType: 'LOGIN_FAILED', operatorId: user.operatorId, description: 'Login rechazado: cuenta bloqueada temporalmente.' });
      respondLocked(res, remaining);
      return;
    }

    const pinMatch = await UserService.verifyPin(user.pin, String(pin));
    if (!pinMatch) {
      const lockMs = await recordFailure('user', user.id);
      await audit({
        tenantId: tenantId!,
        eventType: 'LOGIN_FAILED',
        operatorId: user.operatorId,
        description: lockMs > 0 ? 'Login fallido: PIN incorrecto; cuenta bloqueada temporalmente.' : 'Login fallido: PIN incorrecto.',
      });
      if (lockMs > 0) {
        respondLocked(res, lockMs);
        return;
      }
      res.status(401).json({ error: 'Credenciales inválidas' });
      return;
    }

    // E2: segundo factor (TOTP) de las cuentas que lo tienen activado. No se pide al volver a confirmar el
    // PIN dentro de una sesión ya abierta en esta tablet (desbloqueo del traspaso, abrir un documento).
    let usedBackupCode = false;
    if (!isSameUserSession(req, user, tenantId!)) {
      const second = await checkSecondFactor('user', user, req.body.totp);
      if (second === 'missing') {
        res.status(401).json({ error: 'Introduzca el código de su app de autenticación.', code: 'TOTP_REQUIRED' });
        return;
      }
      if (second === 'invalid') {
        const lockMs = await recordFailure('user', user.id);
        await audit({ tenantId: tenantId!, eventType: 'LOGIN_FAILED', operatorId: user.operatorId, description: 'Login fallido: código de verificación en dos pasos incorrecto.' });
        if (lockMs > 0) {
          respondLocked(res, lockMs);
          return;
        }
        res.status(401).json({ error: 'El código de verificación no es correcto.', code: 'TOTP_INVALID' });
        return;
      }
      usedBackupCode = second === 'ok-backup';
    }

    await recordSuccess('user', user);
    await audit({ tenantId: tenantId!, eventType: 'LOGIN_OK', operatorId: user.operatorId, description: `Inicio de sesión (${user.category}).` });
    if (usedBackupCode) {
      await audit({ tenantId: tenantId!, eventType: 'LOGIN_OK', operatorId: user.operatorId, description: 'Se ha usado un código de respaldo de la verificación en dos pasos.' });
    }

    const token = signUserToken(user, tenantId!);

    // H-1: con mustChangeSecret el token solo sirve para cambiar el PIN o cerrar sesión (checkRole lo impone)
    res.json({ token, user: { id: user.id, operatorId: user.operatorId, name: user.name, role: user.role, category: user.category }, mustChangeSecret: user.mustChangeSecret });
  } catch (error: unknown) {
    logger.error({ err: error }, '[User] Error en loginUser');
    sendError(res, error, 'Error interno en el login');
  }
}

// POST /api/users/logout: invalida en el servidor todos los tokens emitidos al profesional
export async function logoutUser(req: Request, res: Response): Promise<void> {
  try {
    const current = req.currentUser;
    // Un SuperAdmin impersonando no tiene versión de sesión propia en este departamento
    if (current && current.id !== 'superadmin') {
      await UserService.revokeSessions(current.id, req.tenantId!);
    }
    res.status(204).send();
  } catch (error: unknown) {
    sendError(res, error, 'Error al cerrar la sesión');
  }
}

// POST /api/users/me/pin: el propio profesional cambia su PIN (obligatorio si mustChangeSecret, H-1)
export async function changeOwnPin(req: Request, res: Response): Promise<void> {
  const current = req.currentUser;
  const tenantId = req.tenantId!;
  const { currentPin, newPin } = req.body ?? {};

  // Un SuperAdmin impersonando no tiene PIN en este departamento
  if (!current || current.id === 'superadmin') {
    res.status(400).json({ error: 'Esta sesión no tiene PIN propio.' });
    return;
  }
  if (typeof currentPin !== 'string' || typeof newPin !== 'string') {
    res.status(400).json({ error: 'Faltan el PIN actual y el nuevo.' });
    return;
  }
  if (!isValidPin(newPin)) {
    res.status(400).json({ error: PIN_RULE_MESSAGE, code: 'INVALID_PIN' });
    return;
  }

  try {
    const user = await UserService.getUserById(current.id, tenantId);
    if (!user) {
      res.status(404).json({ error: 'Profesional no encontrado' });
      return;
    }
    const remaining = lockRemainingMs(user);
    if (remaining > 0) {
      respondLocked(res, remaining);
      return;
    }
    // El PIN actual cuenta como intento de login: mismo bloqueo por fallos (H1)
    if (!(await UserService.verifyPin(user.pin, currentPin))) {
      const lockMs = await recordFailure('user', user.id);
      if (lockMs > 0) {
        respondLocked(res, lockMs);
        return;
      }
      // 400 y no 401: un 401 cerraría la sesión en la tablet
      res.status(400).json({ error: 'El PIN actual no es correcto.', code: 'INVALID_CURRENT_SECRET' });
      return;
    }
    if (newPin === currentPin) {
      res.status(400).json({ error: 'El PIN nuevo debe ser distinto del actual.', code: 'SAME_SECRET' });
      return;
    }

    const updated = await UserService.changeOwnPin(user.id, tenantId, newPin);
    await audit({ tenantId, eventType: 'SECRET_CHANGED', operatorId: updated.operatorId, description: 'El profesional ha cambiado su PIN.' });

    // Las sesiones anteriores quedan cerradas (tokenVersion): se entrega un token nuevo para seguir trabajando
    res.json({
      token: signUserToken(updated, tenantId),
      user: { id: updated.id, operatorId: updated.operatorId, name: updated.name, role: updated.role },
      mustChangeSecret: false,
    });
  } catch (error: unknown) {
    sendError(res, error, 'Error al cambiar el PIN');
  }
}

// POST /api/users
export async function createUser(req: Request, res: Response): Promise<void> {
  const { operatorId, name, category, pin } = req.body;

  if (!operatorId || !name || !category) {
    res.status(400).json({ error: 'Faltan campos obligatorios' });
    return;
  }

  try {
    const tenantId = req.tenantId!;
    const user = await UserService.createUser({ tenantId, operatorId, name, category, pin });
    res.status(201).json(user);
  } catch (error: unknown) {
    sendError(res, error, 'Error al crear el profesional');
  }
}

// PUT /api/users/:id
export async function updateUser(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { name, category, pin } = req.body;

  try {
    const user = await UserService.updateUser(id, { name, category, pin }, req.tenantId);
    res.json(user);
  } catch (error: unknown) {
    sendError(res, error, 'Error al actualizar el profesional');
  }
}

// DELETE /api/users/:id
export async function deleteUser(req: Request, res: Response): Promise<void> {
  const { id } = req.params;

  try {
    await UserService.deleteUser(id, req.tenantId);
    res.status(204).send();
  } catch (error: unknown) {
    sendError(res, error, 'Error al eliminar el profesional');
  }
}
