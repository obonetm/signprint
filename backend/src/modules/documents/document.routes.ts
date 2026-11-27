import { Router } from 'express';
import multer from 'multer';
import path from 'path';
import crypto from 'crypto';
import fs from 'fs';
import {
  getDocuments,
  uploadDocument,
  assignTemplate,
  deleteDocument,
  downloadDocument,
  printDocument,
  claimDocument,
  releaseDocument,
  processSignature,
  createRevocation,
} from './document.controller';
import { checkRole, allowLocalhostOrAuth } from '../../middlewares/check-role';
import { requireTabletDevice } from '../../middlewares/device-auth';
import rateLimit from 'express-rate-limit';
import { AppError } from '../../errors';
import { ROLES, SIGNER_ROLES, USER_ROLES } from '../../constants';

const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 100, // Máximo 100 peticiones por IP en 15 minutos
  message: { error: 'Demasiadas peticiones desde esta IP, intente de nuevo en 15 minutos.' }
});

const router = Router();

// Configuración de almacenamiento de Multer en disco para evitar OOM con concurrencia alta
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    // El departamento lo fija siempre un middleware previo (resolveTenant o, en la API v1, la clave). Sin él no se
    // guarda nada: antes el archivo acababa en una carpeta 'sistemas' que ningún departamento veía.
    const tenantId = req.tenantId;
    if (!tenantId) return cb(new Error('Subida sin departamento'), '');
    const destDir = path.join(process.cwd(), 'uploads', tenantId, 'pending');
    
    fs.mkdir(destDir, { recursive: true, mode: 0o700 }, (err) => {
      if (err) return cb(err, '');
      cb(null, destDir);
    });
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + crypto.randomBytes(8).toString('hex');
    cb(null, `${file.fieldname}-${uniqueSuffix}.pdf`);
  }
});

// Middleware de Multer con filtro para asegurar que solo se suban archivos PDF
const upload = multer({
  storage,
  limits: {
    fileSize: 20 * 1024 * 1024 // 20 MB max limit to prevent DOS/OOM
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/pdf') {
      cb(null, true);
    } else {
      cb(new AppError('Solo se permiten archivos PDF.', 415));
    }
  }
});

/** D1: la API v1 sube los PDF con la misma configuración (disco, 20 MB, solo PDF). */
export const pdfUpload = upload;

// GET /api/documents?status=PENDING|PROCESSING|COMPLETED
router.get('/', checkRole(USER_ROLES), getDocuments);

// POST /api/documents/upload
router.post('/upload', uploadLimiter, allowLocalhostOrAuth(USER_ROLES), upload.single('pdf'), uploadDocument);

// POST /api/documents/revocations — B5: revocación (Ley 41/2002 art. 8.5) de un consentimiento firmado
router.post('/revocations', checkRole([ROLES.DOCTOR, ROLES.NURSE, ROLES.IT]), createRevocation);

// POST /api/documents/:id/claim
router.post('/:id/claim', checkRole([ROLES.DOCTOR, ROLES.NURSE, ROLES.IT]), claimDocument);
// DELETE /api/documents/:id/claim
// Libera el bloqueo (inactividad, cierre del editor). Lo usa el temporizador de la tablet.
router.delete('/:id/claim', checkRole([ROLES.DOCTOR, ROLES.NURSE, ROLES.IT]), releaseDocument);
// GET /api/documents/:id/download
// Descarga segura del documento original (aplica aislamiento de tenant)
router.get('/:id/download', checkRole(USER_ROLES), downloadDocument);

// POST /api/documents/:id/sign
// Body: { elements, version, encryptedVector }
// Orquesta la firma: procesa vector, llama a microservicio de aplanamiento, aplica OCC y sella.
// H-2: además de la sesión del profesional exige el token de dispositivo de la tablet que reclamó el documento.
router.post('/:id/sign', checkRole(SIGNER_ROLES), requireTabletDevice, processSignature);

// POST /api/documents/:id/print
// Imprime el PDF firmado en la impresora de red configurada
router.post('/:id/print', checkRole(USER_ROLES), printDocument);

// PATCH /api/documents/:id/template
// Body: { templateId: string }
// Asigna manualmente una plantilla a un documento huérfano
router.patch('/:id/template', checkRole(USER_ROLES), assignTemplate);

// DELETE /api/documents/:id
router.delete('/:id', checkRole([ROLES.IT]), deleteDocument);

export default router;
