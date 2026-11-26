import { Router } from 'express';
import { checkRole } from '../middlewares/check-role';
import { requireDeviceOrUser } from '../middlewares/device-auth';
import { createLoginLimiter } from '../middlewares/login-limiter';
import { getUsers, createUser, updateUser, deleteUser, loginUser, logoutUser, changeOwnPin } from '../controllers/user.controller';
import { VALID_ROLES } from '../services/user.service';
import { ROLES } from '../constants';

const router = Router();

// GET /api/users: la pantalla de login lista operadores, pero exige token de dispositivo (login de departamento)
router.get('/',     requireDeviceOrUser, getUsers);

// POST /api/users/login: requiere token de dispositivo, limitador por IP y bloqueo de cuenta
router.post('/login', createLoginLimiter(), requireDeviceOrUser, loginUser);
// POST /api/users/logout: cierre de sesión en el servidor (incrementa tokenVersion)
router.post('/logout', checkRole(VALID_ROLES, { allowPendingSecretChange: true }), logoutUser);
// POST /api/users/me/pin: cambio del propio PIN; es lo único (con el logout) que admite un PIN pendiente de cambio (H-1)
router.post('/me/pin', createLoginLimiter(), checkRole(VALID_ROLES, { allowPendingSecretChange: true }), changeOwnPin);
router.post('/',    checkRole([ROLES.IT]), createUser);
router.put('/:id',  checkRole([ROLES.IT]), updateUser);
router.delete('/:id', checkRole([ROLES.IT]), deleteUser);

export default router;
