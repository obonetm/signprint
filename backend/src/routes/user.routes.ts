import { Router } from 'express';
import { checkRole } from '../middlewares/check-role';
import { requireDeviceOrUser } from '../middlewares/device-auth';
import { createLoginLimiter } from '../middlewares/login-limiter';
import { getUsers, createUser, updateUser, deleteUser, loginUser, logoutUser, changeOwnPin } from '../controllers/user.controller';
import { ROLES, USER_ROLES } from '../constants';

const router = Router();

// GET /api/users: la pantalla de login lista operadores, pero exige token de dispositivo (login de departamento)
router.get('/',     requireDeviceOrUser, getUsers);

// POST /api/users/login: requiere token de dispositivo, limitador por IP y bloqueo de cuenta
router.post('/login', createLoginLimiter(), requireDeviceOrUser, loginUser);
// POST /api/users/logout: cierre de sesión en el servidor (incrementa tokenVersion)
router.post('/logout', checkRole(USER_ROLES, { allowPendingSecretChange: true, allowTotpEnrollment: true }), logoutUser);
// POST /api/users/me/pin: cambio del propio PIN; es lo único (con el logout) que admite un PIN pendiente de cambio (H-1)
router.post('/me/pin', createLoginLimiter(), checkRole(USER_ROLES, { allowPendingSecretChange: true }), changeOwnPin);
// ADR-0018: ya no hay perfiles IT en los departamentos; la verificación en dos pasos es la del SuperAdmin
// (/api/superadmin/me/totp). El login de profesional sigue pidiendo el código si una cuenta lo tuviera activado.

router.post('/',    checkRole([ROLES.IT]), createUser);
router.put('/:id',  checkRole([ROLES.IT]), updateUser);
router.delete('/:id', checkRole([ROLES.IT]), deleteUser);

export default router;
