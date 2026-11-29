import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import prisma from '../lib/prisma';
import { AppError } from '../errors';
import { logger } from '../lib/logger';
import { ACTIVE_DOCUMENT_STATUSES, DOCUMENT_STATUS, PURGED_FILENAME, type DocumentStatus } from '../constants';
import { documentPdfUpload as pdfUpload } from '../lib/uploads';
import { DocumentService } from '../modules/documents/document.service';
import { DocumentUploadService } from '../services/document-upload.service';
import { audit } from '../services/audit.service';
import { apiError, apiKeyRateLimit, requireApiKey, requireScope } from '../middlewares/api-key-auth';
import { buildOpenApiSpec } from '../services/openapi';
import webhookV1Routes from './api-v1-webhooks.routes';
import { DOC_SELECT, toApiDocument } from '../services/api-document';
import { config } from '../config-schema';
import { DocumentActorKind, type DocumentActor } from '../domain/documentState';

/**
 * API REST v1 (funcionalidad D1): integración con el HIS u otros sistemas del hospital.
 * Autenticación con clave de departamento (cabecera Authorization: Bearer clinicsign_…), permisos por clave,
 * límite de peticiones por clave y auditoría de cada escritura. Especificación en GET /api/v1/openapi.json.
 *
 * Las respuestas no incluyen datos del paciente: el HIS ya los tiene y la API solo informa del estado,
 * la verificación (CSV) y entrega el PDF firmado.
 */

const router = Router();

router.get('/openapi.json', (req, res) => {
  res.json(buildOpenApiSpec(config.publicBaseUrl || `${req.protocol}://${req.get('host')}`));
});

router.use(requireApiKey, apiKeyRateLimit);

const SAFE_TEXT = /^[\p{L}\p{N} .,'ºª()-]{1,60}$/u;
const patientSchema = z.object({
  nhc: z.string().regex(/^[A-Za-z0-9-]{1,20}$/).optional(),
  dni: z.string().regex(/^[A-Za-z0-9]{5,20}$/).optional(),
  nombre: z.string().regex(SAFE_TEXT).optional(),
  apellido1: z.string().regex(SAFE_TEXT).optional(),
  apellido2: z.string().regex(SAFE_TEXT).optional(),
}).strict();

const createSchema = z.object({
  filename: z.string().max(200).optional(),
  templateId: z.string().uuid().optional(),
  externalId: z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/, 'externalId: 1-100 caracteres (letras, números, . _ : -)').optional(),
  originPc: z.string().max(60).optional(),
  patient: z.string().max(2000).optional(),
});

/** T-00.6: actor de la máquina de estados; el operador de la auditoría es el de la clave (como hasta ahora). */
const integrationActor = (req: Request): DocumentActor => ({ kind: DocumentActorKind.INTEGRATION, operatorId: req.operatorId ?? 'SYSTEM' });

function zodMessage(error: z.ZodError): string {
  return error.issues.map(i => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
}

// POST /api/v1/documents (multipart): pdf + filename?, templateId?, externalId?, originPc?, patient? (JSON)
router.post('/documents', requireScope('documents:create'), pdfUpload.single('pdf'), async (req: Request, res: Response, next: NextFunction) => {
  const file = req.file;
  try {
    if (!file) return apiError(res, 400, 'PDF_REQUIRED', 'Falta el PDF (campo multipart "pdf").');
    const parsed = createSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      await DocumentUploadService.discardUpload(file.path);
      return apiError(res, 400, 'VALIDATION_ERROR', zodMessage(parsed.error));
    }
    const body = parsed.data;

    let patientMetadata: string | undefined;
    if (body.patient) {
      let raw: unknown;
      try { raw = JSON.parse(body.patient); } catch { raw = undefined; }
      const patient = patientSchema.safeParse(raw);
      if (!patient.success) {
        await DocumentUploadService.discardUpload(file.path);
        return apiError(res, 400, 'VALIDATION_ERROR', `patient: JSON con nhc, dni, nombre, apellido1, apellido2. ${patient.error ? zodMessage(patient.error) : ''}`.trim());
      }
      const p = patient.data;
      patientMetadata = JSON.stringify({ DNI: p.dni ?? '', APELLIDO1: p.apellido1 ?? '', APELLIDO2: p.apellido2 ?? '', NOMBRE: p.nombre ?? '', NHC: p.nhc ?? '' });
    }

    // La plantilla tiene que ser del mismo departamento que la clave
    if (body.templateId && !(await prisma.template.findFirst({ where: { id: body.templateId, tenantId: req.tenantId }, select: { id: true } }))) {
      await DocumentUploadService.discardUpload(file.path);
      return apiError(res, 404, 'TEMPLATE_NOT_FOUND', 'No existe esa plantilla en el departamento de la clave.');
    }

    // La misma subida que el agente y el panel, con los datos propios de la API (AUDITORIA, restos)
    const created = await DocumentService.processUpload(req.tenantId, {
      originPc: body.originPc || 'API',
      filename: body.filename || file.originalname || 'documento.pdf',
      templateId: body.templateId,
    }, file, integrationActor(req), { externalId: body.externalId, patientMetadata });
    const document = await prisma.document.findUniqueOrThrow({ where: { id: created.id }, select: DOC_SELECT });
    res.status(201).location(`/api/v1/documents/${document.id}`).json(toApiDocument(document));
  } catch (error) {
    if (error instanceof AppError && error.code === 'DUPLICATE_EXTERNAL_ID') return apiError(res, 409, error.code, error.message);
    if (error instanceof AppError && error.code === 'INVALID_PDF_FORMAT') return apiError(res, 415, error.code, error.message);
    next(error);
  }
});

const listSchema = z.object({
  status: z.enum(Object.values(DOCUMENT_STATUS) as [DocumentStatus, ...DocumentStatus[]]).optional(),
  externalId: z.string().max(100).optional(),
  since: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
});

// GET /api/v1/documents?status=&externalId=&since=&limit=&cursor=
router.get('/documents', requireScope('documents:read'), async (req, res, next) => {
  try {
    const parsed = listSchema.safeParse(req.query);
    if (!parsed.success) return apiError(res, 400, 'VALIDATION_ERROR', zodMessage(parsed.error));
    const q = parsed.data;
    const rows = await prisma.document.findMany({
      where: {
        tenantId: req.tenantId,
        ...(q.status ? { status: q.status } : {}),
        ...(q.externalId ? { externalId: q.externalId } : {}),
        ...(q.since ? { createdAt: { gte: new Date(q.since) } } : {}),
      },
      select: DOC_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, q.limit);
    res.json({ items: page.map(toApiDocument), nextCursor: rows.length > q.limit ? page[page.length - 1].id : null });
  } catch (error) {
    next(error);
  }
});

async function findDoc(req: Request) {
  return prisma.document.findFirst({ where: { id: String(req.params.id), tenantId: req.tenantId }, select: { ...DOC_SELECT, signedPdfPath: true } });
}

// GET /api/v1/documents/:id
router.get('/documents/:id', requireScope('documents:read'), async (req, res, next) => {
  try {
    const doc = await findDoc(req);
    if (!doc) return apiError(res, 404, 'NOT_FOUND', 'Documento no encontrado en el departamento de la clave.');
    res.json(toApiDocument(doc));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/documents/:id/signed-pdf
router.get('/documents/:id/signed-pdf', requireScope('documents:read'), async (req, res, next) => {
  try {
    const doc = await findDoc(req);
    if (!doc) return apiError(res, 404, 'NOT_FOUND', 'Documento no encontrado en el departamento de la clave.');
    if (doc.status !== DOCUMENT_STATUS.COMPLETED || !doc.signedPdfPath) return apiError(res, 409, 'NOT_SIGNED', 'El documento todavía no está firmado.');
    if (doc.filename === PURGED_FILENAME) return apiError(res, 410, 'PURGED', 'El documento ya no se conserva (plazo de conservación cumplido).');
    const { absolutePath } = await DocumentService.getDownloadFile(doc.id, req.tenantId);
    await audit({ tenantId: req.tenantId, eventType: 'DOCUMENT_DOWNLOADED', operatorId: req.operatorId!, documentId: doc.id, description: 'PDF firmado descargado por la API v1.' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${doc.id}.pdf"`);
    if (doc.signedPdfSha256) res.setHeader('X-Signed-Pdf-Sha256', doc.signedPdfSha256);
    res.sendFile(absolutePath);
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/documents/:id/cancel: solo si está pendiente (nadie lo tiene abierto para firmar)
router.post('/documents/:id/cancel', requireScope('documents:create'), async (req, res, next) => {
  try {
    const doc = await findDoc(req);
    if (!doc) return apiError(res, 404, 'NOT_FOUND', 'Documento no encontrado en el departamento de la clave.');
    if (doc.status !== DOCUMENT_STATUS.PENDING) {
      const why = (ACTIVE_DOCUMENT_STATUSES as string[]).includes(doc.status) ? 'se está firmando ahora mismo' : `su estado es ${doc.status}`;
      return apiError(res, 409, 'NOT_CANCELLABLE', `No se puede cancelar: ${why}.`);
    }
    // La cancelación ya registra DOCUMENT_CANCELLED (una sola entrada en la cadena de auditoría)
    await DocumentService.deleteDocument(doc.id, req.tenantId, integrationActor(req), 'Documento pendiente cancelado por la API v1.');
    const updated = await prisma.document.findUniqueOrThrow({ where: { id: doc.id }, select: DOC_SELECT });
    res.json(toApiDocument(updated));
  } catch (error) {
    next(error);
  }
});

router.use('/webhooks', webhookV1Routes);

// Rutas desconocidas y errores, en el formato de la API v1
router.use((_req, res) => { apiError(res, 404, 'NOT_FOUND', 'Ruta desconocida de la API v1.'); });
// CFG-4: un AppError sin `code` propio recibe el del estado HTTP (antes, todos 'ERROR' o 'BAD_REQUEST')
const CODE_BY_STATUS: Record<number, string> = {
  400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE', 422: 'UNPROCESSABLE', 429: 'RATE_LIMITED', 502: 'UPSTREAM_ERROR', 503: 'UNAVAILABLE',
};
const codeFor = (status: number) => CODE_BY_STATUS[status] ?? (status < 500 ? 'BAD_REQUEST' : 'INTERNAL');

router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof AppError) return apiError(res, err.statusCode, err.code ?? codeFor(err.statusCode), err.message);
  const status = (err as { statusCode?: number; status?: number })?.statusCode ?? (err as { status?: number })?.status;
  if (status && status >= 400 && status < 500) return apiError(res, status, codeFor(status), (err as Error).message);
  logger.error({ err }, '[API v1] Error interno');
  return apiError(res, 500, 'INTERNAL', 'Error interno.');
});

export default router;
