import { Request, Response } from 'express';
import { UserService } from '../services/user.service';
import { sendError } from '../errors';
import { logger } from '../lib/logger';

// Helper para manejo de errores
const handleError = (res: Response, error: unknown, defaultMsg: string) => sendError(res, error, defaultMsg);

// GET /api/global-users
export async function getGlobalUsers(req: Request, res: Response): Promise<void> {
  try {
    // Al no pasar tenantId, UserService obtiene todos los usuarios
    const users = await UserService.getUsers();
    res.json(users);
  } catch (error: unknown) {
    logger.error({ err: error }, '[GlobalUser] Error al obtener profesionales globales');
    sendError(res, error, 'Error al obtener la lista de profesionales globales');
  }
}

// POST /api/global-users
export async function createGlobalUser(req: Request, res: Response): Promise<void> {
  const { tenantId, operatorId, name, role, pin } = req.body;

  if (!tenantId || !operatorId || !name || !role) {
    res.status(400).json({ error: 'Faltan campos obligatorios' });
    return;
  }

  try {
    const user = await UserService.createUser({ tenantId, operatorId, name, role, pin });
    res.status(201).json(user);
  } catch (error: unknown) {
    handleError(res, error, 'Error al crear el profesional global');
  }
}

// PUT /api/global-users/:id
export async function updateGlobalUser(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { tenantId, name, role, pin } = req.body;

  try {
    const user = await UserService.updateUser(id, { tenantId, name, role, pin });
    res.json(user);
  } catch (error: unknown) {
    handleError(res, error, 'Error al actualizar el profesional global');
  }
}

// DELETE /api/global-users/:id
export async function deleteGlobalUser(req: Request, res: Response): Promise<void> {
  const { id } = req.params;

  try {
    await UserService.deleteUser(id);
    res.status(204).send();
  } catch (error: unknown) {
    handleError(res, error, 'Error al eliminar el profesional global');
  }
}
