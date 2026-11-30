import { runAsSystem } from '../lib/tenant-context';
import { Request, Response, NextFunction } from 'express';
import { ROLES } from '../constants';
import { bearerToken, checkSuperAdminAccount, sendGateFailure, verifySuperAdminToken } from '../lib/auth-session';

/**
 * Para operaciones que afectan a TODA la plataforma (alta/baja/edición de departamentos y gestión
 * de usuarios de cualquier departamento). Solo las puede hacer:
 *   - un SuperAdmin (ADR-0018: ya no hay perfiles IT en los departamentos).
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

    // ADR-0018: no hay perfiles IT en los departamentos; la administración global es solo del SuperAdmin
    res.status(403).json({ error: 'Acceso denegado: solo un SuperAdmin puede administrar la plataforma.' });
  } catch {
    res.status(401).json({ error: 'Token inválido o expirado' });
  }
};
