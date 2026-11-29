import { Router } from 'express';
import { createLoginLimiter } from '../middlewares/login-limiter';
import { loginTenant, changeTenantPassword, getDefaultTenant, getTenants, createTenant, updateTenant, deleteTenant, getPublicTenants, getGlobalSettings } from '../controllers/tenant.controller';

const router = Router();

// Endpoint público para que la tablet se autentique con el hospital
router.post('/login', createLoginLimiter(), loginTenant);
// Cambio de la contraseña del departamento (obligatorio en el primer acceso, H-1); mismo limitador que el login
router.post('/change-password', createLoginLimiter(), changeTenantPassword);

// Endpoint público: el departamento por defecto (lo usan el agente sin TENANT_ID y los E2E)
router.get('/default', getDefaultTenant);

// Endpoint público para listar departamentos en el dropdown de login
router.get('/public', getPublicTenants);
router.get('/global-settings', getGlobalSettings);

import { requireGlobalAdmin } from '../middlewares/require-global-admin';

// Gestión de departamentos: solo SuperAdmin o IT del departamento por defecto (no cualquier IT).

router.get('/', requireGlobalAdmin, getTenants);
router.post('/', requireGlobalAdmin, createTenant);
router.put('/:id', requireGlobalAdmin, updateTenant);
router.delete('/:id', requireGlobalAdmin, deleteTenant);

export default router;
