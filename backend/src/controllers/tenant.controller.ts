import { Request, Response } from 'express';
import { TenantService } from '../services/tenant.service';
import { sendError } from '../errors';
import { logger } from '../lib/logger';

// POST /api/tenants/login
export const loginTenant = async (req: Request, res: Response): Promise<void> => {
  try {
    const { slug, password } = req.body;

    if (!slug || !password) {
      res.status(400).json({ error: 'Código de departamento y contraseña son requeridos' });
      return;
    }

    const tenantData = await TenantService.login(slug, password, { deviceId: req.body?.deviceId, userAgent: req.headers['user-agent'] });
    if (!tenantData) {
      res.status(401).json({ error: 'Departamento no encontrado o contraseña incorrecta' });
      return;
    }

    res.json(tenantData);
  } catch (error: unknown) {
    logger.error({ err: error }, '[TenantController] Error en login');
    sendError(res, error, 'Error interno del servidor');
  }
};

// POST /api/tenants/change-password: { slug, currentPassword, newPassword } → mismo cuerpo que el login (H-1)
export const changeTenantPassword = async (req: Request, res: Response): Promise<void> => {
  try {
    const { slug, currentPassword, newPassword } = req.body ?? {};
    if (typeof slug !== 'string' || typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
      res.status(400).json({ error: 'Código de departamento, contraseña actual y contraseña nueva son requeridos' });
      return;
    }

    const tenantData = await TenantService.changePassword(slug, currentPassword, newPassword, { deviceId: req.body?.deviceId, userAgent: req.headers['user-agent'] });
    if (!tenantData) {
      res.status(401).json({ error: 'Departamento no encontrado o contraseña incorrecta' });
      return;
    }
    res.json(tenantData);
  } catch (error: unknown) {
    sendError(res, error, 'Error al cambiar la contraseña del departamento');
  }
};

// GET /api/tenants/default
export const getDefaultTenant = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenant = await TenantService.getDefaultTenant();
    if (!tenant) {
      res.status(404).json({ error: 'No default tenant found' });
      return;
    }
    res.json({ id: tenant.id });
  } catch (error: unknown) {
    logger.error({ err: error }, '[TenantController] Error en getDefaultTenant');
    sendError(res, error, 'Internal server error');
  }
};

// GET /api/tenants/public
export const getPublicTenants = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenants = await TenantService.getPublicTenants();
    res.json(tenants);
  } catch (error: unknown) {
    logger.error({ err: error }, '[TenantController] Error en getPublicTenants');
    sendError(res, error, 'Error interno del servidor');
  }
};

// GET /api/tenants/global-settings
export const getGlobalSettings = async (req: Request, res: Response): Promise<void> => {
  try {
    const settings = await TenantService.getGlobalSettings();
    res.json(settings);
  } catch (error: unknown) {
    logger.error({ err: error }, '[TenantController] Error en getGlobalSettings');
    sendError(res, error, 'Error interno del servidor');
  }
};

// GET /api/tenants
export const getTenants = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenants = await TenantService.getTenants();
    res.json(tenants);
  } catch (error: unknown) {
    logger.error({ err: error }, '[TenantController] Error en getTenants');
    sendError(res, error, 'Error interno del servidor');
  }
};

// POST /api/tenants
export const createTenant = async (req: Request, res: Response): Promise<void> => {
  try {
    const { name, slug, password } = req.body;
    
    if (!name || !slug || !password) {
      res.status(400).json({ error: 'Nombre, código y contraseña son requeridos' });
      return;
    }

    const tenant = await TenantService.createTenant({ name, slug, passwordStr: password });
    res.status(201).json(tenant);
  } catch (error: unknown) {
    logger.error({ err: error }, '[TenantController] Error en createTenant');
    sendError(res, error, 'Error interno del servidor');
  }
};

// PUT /api/tenants/:id
export const updateTenant = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { name, slug, password } = req.body;

    const updated = await TenantService.updateTenant(id, { name, slug, passwordStr: password });
    res.json(updated);
  } catch (error: unknown) {
    logger.error({ err: error }, '[TenantController] Error en updateTenant');
    sendError(res, error, 'Error al actualizar el departamento');
  }
};

// DELETE /api/tenants/:id
export const deleteTenant = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const requestorTenantId = req.tenantId;

    await TenantService.deleteTenant(id, { requestorTenantId, operatorId: req.operatorId ?? req.currentUser?.operatorId ?? 'ADMIN_GLOBAL' });
    res.status(200).json({ success: true });
  } catch (error: unknown) {
    logger.error({ err: error }, '[TenantController] Error en deleteTenant');
    sendError(res, error, 'Error al eliminar el departamento');
  }
};
