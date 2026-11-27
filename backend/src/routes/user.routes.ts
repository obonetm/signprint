import { Router } from 'express';
import { checkRole } from '../middlewares/check-role';
import { requireDeviceOrUser } from '../middlewares/device-auth';
import { createLoginLimiter } from '../middlewares/login-limiter';
import { getUsers, createUser, updateUser, deleteUser, loginUser, logoutUser, changeOwnPin } from '../controllers/user.controller';
import { VALID_ROLES } from '../services/user.service';
import { ROLES } from '../constants';
import { UserService } from '../services/user.service';
import { audit } from '../services/audit.service';
import { AppError } from '../errors';
import { checkSecondFactor, disableTwoFactor, enableTwoFactor, regenerateBackupCodes, setupTwoFactor, twoFactorStatus } from '../services/two-factor.service';

const router = Router();

// GET /api/users: la pantalla de login lista operadores, pero exige token de dispositivo (login de departamento)
router.get('/',     requireDeviceOrUser, getUsers);

// POST /api/users/login: requiere token de dispositivo, limitador por IP y bloqueo de cuenta
router.post('/login', createLoginLimiter(), requireDeviceOrUser, loginUser);
// POST /api/users/logout: cierre de sesión en el servidor (incrementa tokenVersion)
router.post('/logout', checkRole(VALID_ROLES, { allowPendingSecretChange: true, allowTotpEnrollment: true }), logoutUser);
// POST /api/users/me/pin: cambio del propio PIN; es lo único (con el logout) que admite un PIN pendiente de cambio (H-1)
router.post('/me/pin', createLoginLimiter(), checkRole(VALID_ROLES, { allowPendingSecretChange: true }), changeOwnPin);
// E2: verificación en dos pasos (TOTP) de la propia cuenta de IT
const itEnrolling = checkRole([ROLES.IT], { allowTotpEnrollment: true });
router.get('/me/totp', itEnrolling, async (req, res, next) => {
  try { res.json(await twoFactorStatus('user', req.currentUser!.id)); } catch (e) { next(e); }
});
router.post('/me/totp/setup', itEnrolling, async (req, res, next) => {
  try {
    // Nombre de la cuenta en la app de autenticación: distinto para cada IT y departamento
    const label = `${req.currentUser!.operatorId ?? req.currentUser!.id}@${req.tenant?.name ?? req.tenantId}`;
    res.json(await setupTwoFactor('user', req.currentUser!.id, label));
  } catch (e) { next(e); }
});
router.post('/me/totp/enable', createLoginLimiter(), itEnrolling, async (req, res, next) => {
  try {
    const result = await enableTwoFactor('user', req.currentUser!.id, req.body?.code);
    await audit({ tenantId: req.tenantId, eventType: 'SECRET_CHANGED', operatorId: req.currentUser!.operatorId ?? 'IT', description: 'Verificación en dos pasos activada.' });
    res.json(result);
  } catch (e) { next(e); }
});
// Desactivar o regenerar los códigos exige el PIN y un código vigente (no basta con una sesión abierta)
async function confirmPinAndCode(req: import('express').Request) {
  const user = await UserService.getUserById(req.currentUser!.id, req.tenantId);
  if (!user || !(await UserService.verifyPin(user.pin, String(req.body?.pin ?? '')))) throw new AppError('PIN incorrecto.', 400, 'INVALID_CURRENT_SECRET');
  const second = await checkSecondFactor('user', user, req.body?.code);
  if (second !== 'ok' && second !== 'ok-backup') throw new AppError('El código de verificación no es correcto.', 400, 'TOTP_INVALID');
}
router.post('/me/totp/disable', createLoginLimiter(), itEnrolling, async (req, res, next) => {
  try {
    await confirmPinAndCode(req);
    await disableTwoFactor('user', req.currentUser!.id);
    await audit({ tenantId: req.tenantId, eventType: 'SECRET_CHANGED', operatorId: req.currentUser!.operatorId ?? 'IT', description: 'Verificación en dos pasos desactivada.' });
    res.json(await twoFactorStatus('user', req.currentUser!.id));
  } catch (e) { next(e); }
});
router.post('/me/totp/backup-codes', createLoginLimiter(), itEnrolling, async (req, res, next) => {
  try {
    await confirmPinAndCode(req);
    res.json(await regenerateBackupCodes('user', req.currentUser!.id));
  } catch (e) { next(e); }
});

router.post('/',    checkRole([ROLES.IT]), createUser);
router.put('/:id',  checkRole([ROLES.IT]), updateUser);
router.delete('/:id', checkRole([ROLES.IT]), deleteUser);

export default router;
