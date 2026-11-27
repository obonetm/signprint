import { Router } from 'express';
import { getDeviceMappings, upsertDeviceMapping, deleteDeviceMapping } from '../controllers/device.controller';
import { checkRole } from '../middlewares/check-role';
import { ROLES } from '../constants';
import { createPeripheral, listDevices, updateDevice } from '../services/device-registry.service';

const router = Router();

router.get('/mappings', checkRole([ROLES.IT]), getDeviceMappings);
router.post('/mappings', checkRole([ROLES.IT]), upsertDeviceMapping);
router.delete('/mappings/:originPc', checkRole([ROLES.IT]), deleteDeviceMapping);

// C1: inventario de dispositivos (tablets, pads, puestos): solo IT
router.get('/inventory', checkRole([ROLES.IT]), async (req, res, next) => { try { res.json(await listDevices(req.tenantId)); } catch (e) { next(e); } });
router.post('/inventory', checkRole([ROLES.IT]), async (req, res, next) => { try { res.status(201).json(await createPeripheral(req.tenantId, req.operatorId ?? 'IT', req.body ?? {})); } catch (e) { next(e); } });
router.patch('/inventory/:id', checkRole([ROLES.IT]), async (req, res, next) => { try { res.json(await updateDevice(req.tenantId, req.operatorId ?? 'IT', String(req.params.id), req.body ?? {})); } catch (e) { next(e); } });

export default router;
