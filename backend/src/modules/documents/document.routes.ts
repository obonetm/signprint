import { Router } from 'express';
import { documentPdfUpload } from '../../lib/uploads';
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
  retrySeal,
  createRevocation,
} from './document.controller';
import { checkRole, allowLocalhostOrAuth } from '../../middlewares/check-role';
import { requireTabletDevice } from '../../middlewares/device-auth';
import rateLimit from 'express-rate-limit';
import { sharedRateLimitStore } from '../../lib/redis';
import { ROLES, SIGNER_ROLES, USER_ROLES } from '../../constants';

const uploadLimiter = rateLimit({
  store: sharedRateLimitStore('upload'), passOnStoreError: true,
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 100, // Máximo 100 peticiones por IP en 15 minutos
  message: { error: 'Demasiadas peticiones desde esta IP, intente de nuevo en 15 minutos.' }
});

const router = Router();

// Subida del PDF (disco, 20 MB, solo PDF): lib/uploads, compartida con la API v1
const upload = documentPdfUpload;

// GET /api/documents?status=PENDING|PROCESSING|COMPLETED
router.get('/', checkRole(USER_ROLES), getDocuments);

// POST /api/documents/upload
router.post('/upload', uploadLimiter, allowLocalhostOrAuth(USER_ROLES), upload.single('pdf'), uploadDocument);

// POST /api/documents/revocations — B5: revocación (Ley 41/2002 art. 8.5) de un consentimiento firmado
router.post('/revocations', checkRole([ROLES.DOCTOR, ROLES.NURSE, ROLES.IT]), createRevocation);

// POST /api/documents/:id/claim
router.post('/:id/claim', checkRole([ROLES.DOCTOR, ROLES.NURSE]), claimDocument);   // D3: IT no reclama (ADR-0009)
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

// ADR-0010: IT autoriza reintentar el sellado de un documento con error de sellado (SEAL_ERROR)
router.post('/:id/retry-seal', checkRole([ROLES.IT]), retrySeal);

export default router;
