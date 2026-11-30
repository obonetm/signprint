import { Router } from 'express';
import { getTemplates, createTemplate, updateTemplate, deleteTemplate, downloadTemplate } from '../controllers/template.controller';
import { checkRole } from '../middlewares/check-role';
import { ROLES, USER_ROLES } from '../constants';
import { PDF_UPLOAD_MAX_BYTES, templatePdfUpload } from '../lib/uploads';
import { importGlobalTemplate, listGlobalTemplatesForTenant, requireUuid } from '../services/global-template.service';

const router = Router();

// Límite de tamaño (auditoría M7): por encima, MulterError LIMIT_FILE_SIZE → 413 en errorHandler
export const TEMPLATE_MAX_BYTES = PDF_UPLOAD_MAX_BYTES;

// Subida del PDF base (disco, 20 MB, solo PDF): lib/uploads
const upload = templatePdfUpload;

// GET: Visible solo para usuarios logueados del tenant
router.get('/', checkRole(USER_ROLES), getTemplates);
router.get('/:id/download', checkRole(USER_ROLES), downloadTemplate);

// Escritura: solo IT
router.post('/',      checkRole([ROLES.IT]), upload.single('pdf'), createTemplate);
// Plantillas globales publicadas por SuperAdmin: IT las ve y las importa como copia propia de su departamento
router.get('/global', checkRole([ROLES.IT]), async (_req, res, next) => {
  try { res.json(await listGlobalTemplatesForTenant()); } catch (e) { next(e); }
});
router.post('/import-global', checkRole([ROLES.IT]), async (req, res, next) => {
  try { res.status(201).json(await importGlobalTemplate(req.tenantId, requireUuid(req.body?.globalTemplateId, 'plantilla global'))); } catch (e) { next(e); }
});
router.put('/:id',    checkRole([ROLES.IT]), updateTemplate);
router.delete('/:id', checkRole([ROLES.IT]), deleteTemplate);

export default router;
