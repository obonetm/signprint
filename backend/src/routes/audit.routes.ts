import { Router } from 'express';
import { checkRole } from '../middlewares/check-role';
import { exportAuditBundle, exportAuditCsv, listAuditEventTypes, listAuditLogs, verifyAudit } from '../controllers/audit.controller';
import { ROLES } from '../constants';

const router = Router();

// Registro de auditoría del propio departamento: solo IT (M10-lectura)
router.get('/', checkRole([ROLES.IT]), listAuditLogs);
router.get('/event-types', checkRole([ROLES.IT]), listAuditEventTypes);
router.get('/verify', checkRole([ROLES.IT]), verifyAudit);
router.get('/export.csv', checkRole([ROLES.IT]), exportAuditCsv);
// ADR-0020: exportación verificable (cadena completa y anclas) para tools/audit-verify
router.get('/export.json', checkRole([ROLES.IT]), exportAuditBundle);

export default router;
