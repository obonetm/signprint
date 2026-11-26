import { Router } from 'express';
import { getDeviceMappings, upsertDeviceMapping, deleteDeviceMapping } from '../controllers/device.controller';
import { checkRole } from '../middlewares/check-role';
import { ROLES } from '../constants';

const router = Router();

router.get('/mappings', checkRole([ROLES.IT]), getDeviceMappings);
router.post('/mappings', checkRole([ROLES.IT]), upsertDeviceMapping);
router.delete('/mappings/:originPc', checkRole([ROLES.IT]), deleteDeviceMapping);

export default router;
