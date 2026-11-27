import { Router } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { getTemplates, createTemplate, updateTemplate, deleteTemplate, downloadTemplate } from '../controllers/template.controller';
import { checkRole } from '../middlewares/check-role';
import { AppError } from '../errors';
import { ROLES, USER_ROLES } from '../constants';

const router = Router();

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    // resolveTenant ya lo garantiza; sin departamento no se guarda nada (antes iba a una carpeta 'sistemas')
    const tenantId = req.tenantId;
    if (!tenantId) return cb(new Error('Subida sin departamento'), '');
    const dir = path.join(process.cwd(), 'uploads', tenantId, 'templates');
    fs.mkdir(dir, { recursive: true, mode: 0o700 }, (err) => {
      if (err) return cb(err, '');
      cb(null, dir);
    });
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + crypto.randomBytes(8).toString('hex');
    cb(null, `template-${uniqueSuffix}.pdf`);
  }
});

// Límite de tamaño (auditoría M7): por encima, MulterError LIMIT_FILE_SIZE → 413 en errorHandler
export const TEMPLATE_MAX_BYTES = 20 * 1024 * 1024;

const upload = multer({
  storage,
  limits: { fileSize: TEMPLATE_MAX_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/pdf') {
      cb(null, true);
    } else {
      cb(new AppError('Solo se permiten archivos PDF.', 415));
    }
  }
});

// GET: Visible solo para usuarios logueados del tenant
router.get('/', checkRole(USER_ROLES), getTemplates);
router.get('/:id/download', checkRole(USER_ROLES), downloadTemplate);

// Escritura: solo IT
router.post('/',      checkRole([ROLES.IT]), upload.single('pdf'), createTemplate);
router.put('/:id',    checkRole([ROLES.IT]), updateTemplate);
router.delete('/:id', checkRole([ROLES.IT]), deleteTemplate);

export default router;
