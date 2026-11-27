import { auditGlobal } from '../services/audit.service';
import bcrypt from 'bcryptjs';
import prisma from '../lib/prisma';
import { AppError } from '../errors';
import { checkSecondFactor, disableTwoFactor, enableTwoFactor, setupTwoFactor, twoFactorStatus } from '../services/two-factor.service';
import { Router } from 'express';
import { loginSuperAdmin, changeSuperAdminPassword, getTenants, createTenant, updateTenant, deleteTenant, getGlobalTemplates } from '../controllers/superadmin.controller';
import { requireSuperAdmin, requireSuperAdminAllowingPendingChange } from '../middlewares/require-superadmin';
import { createLoginLimiter } from '../middlewares/login-limiter';

const router = Router();

router.post('/login', createLoginLimiter({ max: Number(process.env.SUPERADMIN_LOGIN_RATE_LIMIT_MAX || 10) }), loginSuperAdmin);

// Cambio de contraseña: lo único que admite una cuenta con la contraseña inicial pendiente de cambio (H-1)
// E2: verificación en dos pasos de la propia cuenta de SuperAdmin (admitida también sin TOTP si es obligatoria)
const saLimiter = createLoginLimiter({ max: Number(process.env.SUPERADMIN_LOGIN_RATE_LIMIT_MAX || 10) });
router.get('/me/totp', requireSuperAdminAllowingPendingChange, async (req, res, next) => {
  try { res.json(await twoFactorStatus('superAdmin', req.currentUser!.id)); } catch (e) { next(e); }
});
router.post('/me/totp/setup', requireSuperAdminAllowingPendingChange, async (req, res, next) => {
  try { res.json(await setupTwoFactor('superAdmin', req.currentUser!.id, `superadmin:${req.currentUser!.name ?? req.currentUser!.id}`)); } catch (e) { next(e); }
});
router.post('/me/totp/enable', saLimiter, requireSuperAdminAllowingPendingChange, async (req, res, next) => {
  try {
    const result = await enableTwoFactor('superAdmin', req.currentUser!.id, req.body?.code);
    await auditGlobal({ eventType: 'SECRET_CHANGED', operatorId: `SUPERADMIN:${req.currentUser!.name ?? ''}`, description: 'Verificación en dos pasos activada.' });
    res.json(result);
  } catch (e) { next(e); }
});
router.post('/me/totp/disable', saLimiter, requireSuperAdmin, async (req, res, next) => {
  try {
    const admin = await prisma.superAdmin.findUnique({ where: { id: req.currentUser!.id } });
    if (!admin || !(await bcrypt.compare(String(req.body?.password ?? ''), admin.password))) throw new AppError('Contraseña incorrecta.', 400, 'INVALID_CURRENT_SECRET');
    const second = await checkSecondFactor('superAdmin', admin, req.body?.code);
    if (second !== 'ok' && second !== 'ok-backup') throw new AppError('El código de verificación no es correcto.', 400, 'TOTP_INVALID');
    await disableTwoFactor('superAdmin', admin.id);
    await auditGlobal({ eventType: 'SECRET_CHANGED', operatorId: `SUPERADMIN:${admin.username}`, description: 'Verificación en dos pasos desactivada.' });
    res.json(await twoFactorStatus('superAdmin', admin.id));
  } catch (e) { next(e); }
});
router.post('/change-password', createLoginLimiter({ max: Number(process.env.SUPERADMIN_LOGIN_RATE_LIMIT_MAX || 10) }), requireSuperAdminAllowingPendingChange, changeSuperAdminPassword);

// Rutas protegidas para SuperAdministrador
router.use(requireSuperAdmin);

router.get('/tenants', getTenants);
router.post('/tenants', createTenant);
router.put('/tenants/:id', updateTenant);
router.delete('/tenants/:id', deleteTenant);

router.get('/templates', getGlobalTemplates);

export default router;
