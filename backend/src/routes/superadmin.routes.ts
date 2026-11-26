import { Router } from 'express';
import { loginSuperAdmin, changeSuperAdminPassword, getTenants, createTenant, updateTenant, deleteTenant, getGlobalTemplates } from '../controllers/superadmin.controller';
import { requireSuperAdmin, requireSuperAdminAllowingPendingChange } from '../middlewares/require-superadmin';
import { createLoginLimiter } from '../middlewares/login-limiter';

const router = Router();

router.post('/login', createLoginLimiter({ max: Number(process.env.SUPERADMIN_LOGIN_RATE_LIMIT_MAX || 10) }), loginSuperAdmin);

// Cambio de contraseña: lo único que admite una cuenta con la contraseña inicial pendiente de cambio (H-1)
router.post('/change-password', createLoginLimiter({ max: Number(process.env.SUPERADMIN_LOGIN_RATE_LIMIT_MAX || 10) }), requireSuperAdminAllowingPendingChange, changeSuperAdminPassword);

// Rutas protegidas para SuperAdministrador
router.use(requireSuperAdmin);

router.get('/tenants', getTenants);
router.post('/tenants', createTenant);
router.put('/tenants/:id', updateTenant);
router.delete('/tenants/:id', deleteTenant);

router.get('/templates', getGlobalTemplates);

export default router;
