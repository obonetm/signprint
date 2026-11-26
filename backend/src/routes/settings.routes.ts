import { Router } from 'express';
import { checkRole } from '../middlewares/check-role';
import { requireGlobalAdmin } from '../middlewares/require-global-admin';
import { getSettings, updateSetting, updateTenantProfile, getAgentKeyStatus, rotateAgentKey } from '../controllers/settings.controller';
import { getBiometricKeyStatus, importBiometricKey } from '../controllers/biometric-key.controller';
import { ROLES, USER_ROLES } from '../constants';

const router = Router();

// GET /api/settings requiere autenticación (cualquier rol) para proteger contra fugas cross-tenant
router.get('/', checkRole(USER_ROLES), getSettings);

// Clave del agente de ingesta (windows-agent) del departamento: solo IT
router.get('/agent-key', checkRole([ROLES.IT]), getAgentKeyStatus);
router.post('/agent-key', checkRole([ROLES.IT]), rotateAgentKey);

// A5: clave pública de custodia del vector biométrico del departamento: solo IT
router.get('/biometric-key', checkRole([ROLES.IT]), getBiometricKeyStatus);
router.post('/biometric-key', checkRole([ROLES.IT]), importBiometricKey);

// PUT /api/settings/tenant-profile: el perfil GLOBAL (nombre y logo de toda la plataforma) solo lo edita
// el IT del departamento por defecto o un SuperAdmin (L9); el IT de otro departamento recibe 403
router.put('/tenant-profile', requireGlobalAdmin, updateTenantProfile);

// PUT /api/settings/:key requiere ser de IT
router.put('/:key', checkRole([ROLES.IT]), updateSetting);

export default router;
