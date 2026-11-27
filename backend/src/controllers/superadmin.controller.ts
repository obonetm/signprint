import { checkSecondFactor } from '../services/two-factor.service';
import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'crypto';
import prisma from '../lib/prisma';
import { SUPERADMIN_JWT_SECRET } from '../config';
import { burnDummyHash, lockRemainingMs, recordFailure, recordSuccess, respondLocked } from '../services/login-guard.service';
import { sendError } from '../errors';
import { auditGlobal } from '../services/audit.service';
import { SUPERADMIN_PASSWORD_MIN_LENGTH, ROLES } from '../constants';
import { logger } from '../lib/logger';
import { errorCode } from '../utils/unknown';
import type { Prisma } from '@prisma/client';

/** Campos del departamento que se devuelven al SuperAdmin: nunca el hash de la contraseña. */
const TENANT_PUBLIC_SELECT = {
  id: true,
  name: true,
  slug: true,
  logoUrl: true,
  plan: true,
  isActive: true,
  createdAt: true,
  mustChangeSecret: true,
} satisfies Prisma.TenantSelect;

function signSuperAdminToken(admin: { id: string; name: string }): string {
  return jwt.sign(
    { userId: admin.id, role: ROLES.SUPERADMIN, name: admin.name },
    SUPERADMIN_JWT_SECRET,
    {
      expiresIn: '8h',
      jwtid: randomUUID(),
      issuer: 'clinical-print-sign-auth',
      audience: 'clinical-print-sign-tablet'
    }
  );
}

// POST /api/superadmin/login
export const loginSuperAdmin = async (req: Request, res: Response): Promise<void> => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      res.status(400).json({ error: 'Usuario y contraseña son requeridos' });
      return;
    }

    const admin = await prisma.superAdmin.findUnique({ where: { username: String(username) } });
    // Sin departamento propio: se registra en el departamento por defecto con prefijo SUPERADMIN:
    const attempted = `SUPERADMIN:${String(username)}`;

    if (!admin) {
      await burnDummyHash(String(password));
      await auditGlobal({ eventType: 'LOGIN_FAILED', operatorId: attempted, description: 'Login de SuperAdmin fallido: usuario inexistente.' });
      res.status(401).json({ error: 'Credenciales inválidas' });
      return;
    }

    const remaining = lockRemainingMs(admin);
    if (remaining > 0) {
      await auditGlobal({ eventType: 'LOGIN_FAILED', operatorId: attempted, description: 'Login de SuperAdmin rechazado: cuenta bloqueada temporalmente.' });
      respondLocked(res, remaining);
      return;
    }

    const isMatch = await bcrypt.compare(String(password), admin.password);
    if (!isMatch) {
      const lockMs = await recordFailure('superAdmin', admin.id);
      await auditGlobal({
        eventType: 'LOGIN_FAILED',
        operatorId: attempted,
        description: lockMs > 0 ? 'Login de SuperAdmin fallido: contraseña incorrecta; cuenta bloqueada temporalmente.' : 'Login de SuperAdmin fallido: contraseña incorrecta.',
      });
      if (lockMs > 0) {
        respondLocked(res, lockMs);
        return;
      }
      res.status(401).json({ error: 'Credenciales inválidas' });
      return;
    }

    // E2: segundo factor (TOTP o código de respaldo) si la cuenta lo tiene activado
    const second = await checkSecondFactor('superAdmin', admin, req.body.totp);
    if (second === 'missing') {
      res.status(401).json({ error: 'Introduzca el código de su app de autenticación.', code: 'TOTP_REQUIRED' });
      return;
    }
    if (second === 'invalid') {
      const lockMs = await recordFailure('superAdmin', admin.id);
      await auditGlobal({ eventType: 'LOGIN_FAILED', operatorId: attempted, description: 'Login de SuperAdmin fallido: código de verificación en dos pasos incorrecto.' });
      if (lockMs > 0) {
        respondLocked(res, lockMs);
        return;
      }
      res.status(401).json({ error: 'El código de verificación no es correcto.', code: 'TOTP_INVALID' });
      return;
    }

    await recordSuccess('superAdmin', admin);
    await auditGlobal({ eventType: 'LOGIN_OK', operatorId: `SUPERADMIN:${admin.username}`, description: `Inicio de sesión de SuperAdmin (${admin.name}).` });

    // H-1: con la contraseña inicial pendiente, el token solo sirve para cambiarla (requireSuperAdmin lo impone)
    res.json({ 
      token: signSuperAdminToken(admin),
      user: { id: admin.id, name: admin.name, role: ROLES.SUPERADMIN },
      mustChangeSecret: admin.mustChangeSecret,
    });
  } catch (error: unknown) {
    logger.error({ err: error }, '[SuperAdminController] Error en login');
    sendError(res, error, 'Error interno en el login');
  }
};

// POST /api/superadmin/change-password: { currentPassword, newPassword } (obligatorio en el primer acceso, H-1)
export const changeSuperAdminPassword = async (req: Request, res: Response): Promise<void> => {
  try {
    const { currentPassword, newPassword } = req.body ?? {};
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
      res.status(400).json({ error: 'Contraseña actual y contraseña nueva son requeridas' });
      return;
    }
    const admin = await prisma.superAdmin.findUnique({ where: { id: req.currentUser!.id } });
    if (!admin) {
      res.status(401).json({ error: 'SuperAdministrador no encontrado.' });
      return;
    }
    const remaining = lockRemainingMs(admin);
    if (remaining > 0) {
      respondLocked(res, remaining);
      return;
    }
    if (!(await bcrypt.compare(currentPassword, admin.password))) {
      const lockMs = await recordFailure('superAdmin', admin.id);
      if (lockMs > 0) {
        respondLocked(res, lockMs);
        return;
      }
      res.status(400).json({ error: 'La contraseña actual no es correcta.', code: 'INVALID_CURRENT_SECRET' });
      return;
    }
    if (newPassword.length < SUPERADMIN_PASSWORD_MIN_LENGTH) {
      res.status(400).json({ error: `La contraseña nueva debe tener al menos ${SUPERADMIN_PASSWORD_MIN_LENGTH} caracteres.`, code: 'WEAK_SECRET' });
      return;
    }
    if (newPassword === currentPassword) {
      res.status(400).json({ error: 'La contraseña nueva debe ser distinta de la actual.', code: 'SAME_SECRET' });
      return;
    }

    const updated = await prisma.superAdmin.update({
      where: { id: admin.id },
      data: { password: await bcrypt.hash(newPassword, 10), mustChangeSecret: false, failedAttempts: 0, lockedUntil: null },
    });
    await auditGlobal({ eventType: 'SECRET_CHANGED', operatorId: `SUPERADMIN:${updated.username}`, description: 'El SuperAdmin ha cambiado su contraseña.' });
    res.json({ token: signSuperAdminToken(updated), user: { id: updated.id, name: updated.name, role: ROLES.SUPERADMIN }, mustChangeSecret: false });
  } catch (error: unknown) {
    sendError(res, error, 'Error al cambiar la contraseña');
  }
};

// GET /api/superadmin/tenants
export const getTenants = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenants = await prisma.tenant.findMany({
      orderBy: { name: 'asc' },
      select: {
        ...TENANT_PUBLIC_SELECT,
        _count: {
          select: { documents: true, users: true }
        }
      }
    });
    res.json(tenants);
  } catch (error: unknown) {
    logger.error({ err: error }, '[SuperAdminController] Error en getTenants');
    sendError(res, error, 'Error interno al obtener departamentos');
  }
};

// POST /api/superadmin/tenants
export const createTenant = async (req: Request, res: Response): Promise<void> => {
  try {
    const { name, slug, password } = req.body;
    if (!name || !slug || !password) {
      res.status(400).json({ error: 'Nombre, código y contraseña requeridos' });
      return;
    }
    const passwordStr = await bcrypt.hash(password, 10);
    const tenant = await prisma.tenant.create({
      // H-1: la contraseña la fija el SuperAdmin: la primera tablet debe cambiarla
      data: { name, slug, password: passwordStr, plan: 'pro', mustChangeSecret: true },
      select: TENANT_PUBLIC_SELECT,
    });
    res.status(201).json(tenant);
  } catch (error: unknown) {
    if (errorCode(error) === 'P2002') res.status(409).json({ error: 'El código de departamento ya existe' });
    else sendError(res, error, 'Error al crear departamento');
  }
};

// PUT /api/superadmin/tenants/:id
export const updateTenant = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { name, slug, password, isActive } = req.body;
    const updateData: Prisma.TenantUpdateInput = { name, slug, isActive };
    
    if (password) {
      updateData.password = await bcrypt.hash(password, 10);
      updateData.mustChangeSecret = true; // H-1: restablecida por el SuperAdmin
    }
    
    const tenant = await prisma.tenant.update({
      where: { id },
      data: updateData,
      select: TENANT_PUBLIC_SELECT,
    });
    res.json(tenant);
  } catch (error) {
    sendError(res, error, 'Error al actualizar departamento');
  }
};

// DELETE /api/superadmin/tenants/:id
export const deleteTenant = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    
    // Todo o nada: un fallo intermedio no debe dejar el departamento a medias.
    // Orden: AuditLog primero (FK Restrict hacia Document), documentos antes que plantillas.
    await prisma.$transaction(async (tx) => {
      await tx.auditLog.deleteMany({ where: { tenantId: id } });
      await tx.document.deleteMany({ where: { tenantId: id } });
      await tx.templateRule.deleteMany({ where: { template: { tenantId: id } } });
      await tx.template.deleteMany({ where: { tenantId: id } });
      await tx.user.deleteMany({ where: { tenantId: id } });
      await tx.deviceMapping.deleteMany({ where: { tenantId: id } });
      await tx.setting.deleteMany({ where: { tenantId: id } });
      // D1/D2/C1: claves de API, webhooks (con sus entregas, en cascada) e inventario de dispositivos
      await tx.apiKey.deleteMany({ where: { tenantId: id } });
      await tx.webhook.deleteMany({ where: { tenantId: id } });
      await tx.device.deleteMany({ where: { tenantId: id } });
      await tx.tenant.delete({ where: { id } });
    });
    res.json({ success: true });
  } catch (error) {
    logger.error({ err: error }, 'deleteTenant error');
    sendError(res, error, 'Error al eliminar departamento');
  }
};

// GET /api/superadmin/templates
export const getGlobalTemplates = async (req: Request, res: Response): Promise<void> => {
  try {
    const templates = await prisma.globalTemplate.findMany();
    res.json(templates);
  } catch (error) {
    sendError(res, error, 'Error al obtener plantillas globales');
  }
};
