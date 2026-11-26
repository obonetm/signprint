import { Router } from 'express';
import { requireGlobalAdmin } from '../middlewares/require-global-admin';
import { getGlobalUsers, createGlobalUser, updateGlobalUser, deleteGlobalUser } from '../controllers/global-user.controller';

const router = Router();

// Rutas globales para gestión de usuarios.
// Solo SuperAdmin o IT del departamento por defecto; operan sobre cualquier departamento.
router.get('/', requireGlobalAdmin, getGlobalUsers);
router.post('/', requireGlobalAdmin, createGlobalUser);
router.put('/:id', requireGlobalAdmin, updateGlobalUser);
router.delete('/:id', requireGlobalAdmin, deleteGlobalUser);

export default router;
