import { Request, Response } from 'express';
import { DocumentService } from './document.service';
import { sendError } from '../../errors';
import { audit } from '../../services/audit.service';
import { FilenameUtils } from '../../utils/filename.utils';
import { decodeDeviceToken } from '../../services/device-token.service';
import * as RevocationService from '../../services/revocation.service';
import { SocketService } from '../../services/socket.service';
import { z } from 'zod';
import { DOCUMENT_STATUS, LOCAL_AGENT_OPERATOR_ID, type DocumentStatus } from '../../constants';
import { assertPinForSignedDocument } from '../../services/signed-docs-pin';
import { actorForRole, DocumentActorKind, type DocumentActor } from '../../domain/documentState';
import { DocumentUploadService } from '../../services/document-upload.service';
import prisma from '../../lib/prisma';
import { config } from '../../config-schema';
import { SIGNER_ROLES } from '../../constants';
import { verifySealedUserToken } from '../../lib/auth-session';
import { offlineQueuePublicKey, unsealOfflineSignature } from '../../services/offline-queue.service';

/** Tamaño de página de GET /api/documents (SEC-2): antes se devolvía el departamento entero. */
export const DOCUMENT_PAGE_DEFAULT = 200;
export const DOCUMENT_PAGE_MAX = 500;

const listQuerySchema = z.object({
  status: z.enum(Object.values(DOCUMENT_STATUS) as [DocumentStatus, ...DocumentStatus[]], { message: 'Estado de documento no válido.' }).optional(),
  deviceGroup: z.string().trim().max(100, 'Grupo de dispositivo inválido.').optional(),
  limit: z.coerce.number().int().min(1).max(DOCUMENT_PAGE_MAX).default(DOCUMENT_PAGE_DEFAULT),
  cursor: z.string().min(1).max(64).optional(),
  _t: z.string().optional(), // antiguo cache-buster del frontend: se ignora
});

export const getDocuments = async (req: Request, res: Response) => {
  try {
    const tenantId = req.tenantId;
    if (!tenantId) {
      return res.status(401).json({ error: 'Acceso denegado. Tenant no especificado.' });
    }

    // Grupo de quiosco: una tablet emparejada solo recibe los documentos de su grupo.
    // SEC-2/CFG-5: estado, tamaño de página y cursor validados
    const query = listQuerySchema.safeParse(req.query);
    if (!query.success) {
      return res.status(400).json({ error: query.error.issues[0]?.message ?? 'Parámetros no válidos.' });
    }
    const { status, deviceGroup, limit, cursor } = query.data;

    const page = await DocumentService.getDocuments(tenantId, { status, deviceGroup: deviceGroup || undefined, limit, cursor });
    // La respuesta sigue siendo la lista; si hay más, el cursor de la página siguiente va en una cabecera
    if (page.nextCursor) res.setHeader('X-Next-Cursor', page.nextCursor);
    return res.status(200).json(page.items);
  } catch (error: unknown) {
    return sendError(res, error, 'Error interno al obtener los documentos.');
  }
};

export const uploadDocument = async (req: Request, res: Response) => {
  try {
    if (!req.file || !req.tenantId) {
      return res.status(400).json({ error: 'No se ha proporcionado ningún archivo PDF o falta tenant.' });
    }

    // T-00.6 / ADR-0009: el agente (certificado de cliente, marca `isLocalAgent`) o un usuario del panel; la
    // auditoría registra el operador real (INGESTA-LOCAL o el operatorId del token), ya no SYSTEM
    let actor: DocumentActor;
    try {
      actor = req.isLocalAgent
        ? { kind: DocumentActorKind.AGENT, operatorId: LOCAL_AGENT_OPERATOR_ID }
        : actorForRole(req.currentUser?.role, req.operatorId ?? 'UNKNOWN');
    } catch (error) {
      await DocumentUploadService.discardUpload(req.file.path); // multer ya escribió el PDF (L9)
      throw error;
    }
    // T-05.2b / T-05.3b: el agente (mTLS) envía siempre Idempotency-Key (sha256-<hex> del PDF) y su agentId sale del
    // certificado; con ellos se comprueba el hash y se rechazan los duplicados
    let agentUpload: { idempotencyKey: string; sourceAgent: string } | undefined;
    if (req.agentId) {
      const rawKey = req.headers['idempotency-key'];
      if (typeof rawKey !== 'string' || !rawKey) {
        await DocumentUploadService.discardUpload(req.file.path);
        return res.status(400).json({ error: 'Falta la cabecera Idempotency-Key (sha256-<hex> del PDF).' });
      }
      agentUpload = { idempotencyKey: rawKey, sourceAgent: req.agentId };
    }
    const document = await DocumentService.processUpload(req.tenantId, req.body, req.file, actor, { agentUpload });

    return res.status(201).json({
      message: 'Documento subido e inicializado exitosamente.',
      document
    });
  } catch (error: unknown) {
    return sendError(res, error, 'Error interno del servidor al procesar la subida del documento.');
  }
};

export const assignTemplate = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { templateId } = req.body;
    const tenantId = req.tenantId;
    const operatorId = req.operatorId;   // del token (checkRole), nunca del cuerpo

    if (!tenantId || !operatorId) {
      return res.status(401).json({ error: 'Sesión no válida.' });
    }
    if (typeof templateId !== 'string' || !templateId) {
      return res.status(400).json({ error: 'El templateId es obligatorio.' });
    }

    const document = await DocumentService.assignTemplate(id, tenantId, templateId, operatorId);

    return res.status(200).json(document);
  } catch (error: unknown) {
    return sendError(res, error, 'Error al asignar la plantilla.');
  }
};

export const claimDocument = async (req: Request, res: Response) => {
  const { id } = req.params;
  // H-2: la tablet es la del token de dispositivo (la que luego tendrá que firmar), nunca la del cuerpo
  const rawDevice = req.headers['x-device-token'];
  const device = typeof rawDevice === 'string' && req.tenant ? decodeDeviceToken(rawDevice, req.tenant) : null;
  if (!device) {
    return res.status(403).json({ error: 'Esta acción solo puede hacerse desde una tablet autorizada del departamento.', code: 'DEVICE_TOKEN_REQUIRED' });
  }
  const tabletId = device.tabletId;
  // El operador sale del token (checkRole), no del cuerpo: el cliente no puede suplantarlo en la auditoría
  const operatorId = req.operatorId;
  const tenantId = req.tenantId;

  if (!tabletId || !operatorId || !tenantId) {
    return res.status(400).json({ error: 'Faltan parámetros obligatorios.' });
  }

  try {
    const actor = actorForRole(req.currentUser?.role, operatorId);
    const { updatedDocument, auditLog, signNonce } = await DocumentService.claimDocument(id, tenantId, tabletId, actor);

    return res.status(200).json({
      message: `Documento bloqueado exitosamente por la tableta ${tabletId}.`,
      document: updatedDocument,
      auditLog,
      // A2: solo esta respuesta lleva el nonce; la tablet lo usa para vincular el vector biométrico
      signNonce
    });
  } catch (error: unknown) {
    return sendError(res, error, 'Conflicto al bloquear el documento.');
  }
};

export const releaseDocument = async (req: Request, res: Response) => {
  const { id } = req.params;
  const tenantId = req.tenantId;
  const operatorId = req.operatorId;

  if (!tenantId || !operatorId) {
    return res.status(401).json({ error: 'Sesión no válida.' });
  }

  try {
    // Solo quien lo reclamó o un perfil IT (el actor IT puede liberar el bloqueo de otro)
    const document = await DocumentService.releaseDocument(id, tenantId, actorForRole(req.currentUser?.role, operatorId));
    return res.status(200).json({ message: 'Documento liberado.', document });
  } catch (error: unknown) {
    return sendError(res, error, 'No se pudo liberar el documento.');
  }
};

/** Quién firma y qué: de la sesión (POST …/sign) o del sobre sellado de la cola sin conexión (ADR-0016). */
interface SignInput {
  tenantId: string;
  operatorId: string;
  role: string | undefined;
  /** requireTabletDevice (H-2) */
  tabletId: string | undefined;
  body: Record<string, unknown>;
  /** La firma llegó de la cola sin conexión (sign-sealed) */
  offline?: boolean;
}

/** Firma el documento y responde (200 firmado, 202 pendiente de sello). `onSigned` corre tras tomar la firma. */
async function signAndRespond(res: Response, id: string, input: SignInput, onSigned?: () => Promise<void>) {
  const {
    elements, version, encryptedVector, evidenceJustification, privacyNoticeSha256, signers, handoff, consentDecision,
    documentSha256, deviceTime, clockSkewMs,
  } = input.body;
  try {
    const { updatedDocument, auditLog, signedRelPath, pending } = await DocumentService.processSignature(
      id,
      input.tenantId,
      elements as Parameters<typeof DocumentService.processSignature>[2],
      version !== undefined ? Number(version) : undefined,
      typeof encryptedVector === 'string' ? encryptedVector : undefined,
      input.operatorId,
      input.tabletId,
      evidenceJustification, // A3: solo si la plantilla admite firmar por debajo del nivel mínimo
      privacyNoticeSha256, // F7: qué texto informativo mostró la tablet
      signers, // B1: identificación de cada firmante distinto del profesional
      handoff, // B3: cómo fue el turno de cada firmante con la tablet bloqueada
      consentDecision, // B4: negativa del paciente o su representante
      input.role, // T-00.6: el actor de la máquina de estados sale del rol autenticado
      // T-07.3: hash del PDF que vio la tablet y su hora declarada (con el desfase medido); offline si llegó sellada
      { documentSha256, deviceTime, clockSkewMs, offline: input.offline === true }
    );
    if (onSigned) await onSigned();

    // ADR-0010 (T-03.2c): la firma está tomada; el sellado se completará después (TSA caída) o lo revisará IT
    if (pending) {
      const sealError = updatedDocument.status === DOCUMENT_STATUS.SEAL_ERROR;
      return res.status(202).json({
        message: sealError
          ? 'Firma recibida. El sellado no superó la validación: IT lo revisará.'
          : 'Firma recibida. Pendiente del sello de tiempo: se completará automáticamente.',
        pending: true,
        document: updatedDocument,
        auditLog,
      });
    }

    return res.status(200).json({
      message: 'Documento firmado, aplanado y completado exitosamente.',
      document: updatedDocument,
      auditLog,
      signedPdfPath: signedRelPath,
    });
  } catch (error: unknown) {
    return sendError(res, error, 'Error interno del servidor al procesar la firma.');
  }
}

export const processSignature = async (req: Request, res: Response) => {
  const tenantId = req.tenantId;
  const operatorId = req.operatorId;
  if (!tenantId || !operatorId) return res.status(401).json({ error: 'Sesión no válida.' });
  const body: Record<string, unknown> = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {};
  return signAndRespond(res, req.params.id, { tenantId, operatorId, role: req.currentUser?.role, tabletId: res.locals.tabletId, body });
};

/**
 * ADR-0016: firma que la tablet guardó sin conexión, sellada para el servidor. La autentica el token de dispositivo
 * (requireTabletDevice) y el JWT del profesional que viaja dentro del sobre: auténtico, del mismo departamento, de un
 * profesional que sigue existiendo con rol de firma y emitido hace menos de OFFLINE_SIGNATURE_MAX_HOURS (se admite
 * aunque haya caducado o se cerrase la sesión después: la firma se hizo con ella). El resto de reglas (quien firma es
 * quien reclamó, en la tablet que reclamó, versión, nonce, nivel de evidencia) son las de cualquier firma. El mismo
 * sobre no firma dos veces: si el documento ya lo registró, responde 200 `alreadyApplied`.
 */
export const processSealedSignature = async (req: Request, res: Response) => {
  const { id } = req.params;
  const tenantId = req.tenantId;
  const tabletId: string | undefined = res.locals.tabletId;
  if (!tenantId || !tabletId) return res.status(401).json({ error: 'Dispositivo no autorizado.' });
  try {
    const sealed = unsealOfflineSignature(req.body, tenantId, id);
    const claims = verifySealedUserToken(sealed.authToken);
    const nowSeconds = Date.now() / 1000;
    const maxAgeSeconds = config.offlineSignatureMaxHours * 3600;
    if (!claims || claims.tenantId !== tenantId || typeof claims.iat !== 'number') {
      return res.status(401).json({ error: 'La sesión con la que se firmó no es válida.', code: 'OFFLINE_SESSION_INVALID' });
    }
    if (claims.iat > nowSeconds + 300 || nowSeconds - claims.iat > maxAgeSeconds) {
      return res.status(401).json({
        error: `La firma sin conexión llegó más de ${config.offlineSignatureMaxHours} h después de iniciar la sesión con que se hizo.`,
        code: 'OFFLINE_SESSION_EXPIRED',
      });
    }
    const user = await prisma.user.findFirst({
      where: { id: claims.userId, tenantId },
      select: { operatorId: true, role: true, tenant: { select: { isActive: true } } },
    });
    if (!user || !user.tenant.isActive || !(SIGNER_ROLES as readonly string[]).includes(user.role)) {
      return res.status(403).json({ error: 'El profesional que firmó ya no puede firmar en este departamento.', code: 'OFFLINE_SIGNER_NOT_ALLOWED' });
    }

    // Idempotencia por id de firma (T-07.3): un reenvío del sobre ya aplicado no es un conflicto
    const current = await prisma.document.findFirst({ where: { id, tenantId }, select: { offlineSignatureId: true } });
    if (current?.offlineSignatureId === sealed.signatureId) {
      return res.status(200).json({ message: 'La firma ya se había recibido.', alreadyApplied: true });
    }

    return signAndRespond(res, id, { tenantId, operatorId: user.operatorId, role: user.role, tabletId, body: sealed.body, offline: true }, async () => {
      await prisma.document.updateMany({ where: { id, tenantId }, data: { offlineSignatureId: sealed.signatureId } });
    });
  } catch (error: unknown) {
    return sendError(res, error, 'No se pudo procesar la firma sin conexión.');
  }
};

/** T-07.4: desfase máximo entre el reloj de la tablet y el del servidor para dejar firmar sin conexión. */
export const OFFLINE_MAX_CLOCK_SKEW_MS = 5 * 60_000;

/**
 * ADR-0016: clave pública con la que la tablet sella su cola sin conexión (503 si no está configurada) y los límites de
 * la cola que la tablet aplica (T-07.2, T-07.4): firmas guardadas, horas sin contactar con el servidor y desfase de reloj.
 */
export const getOfflineQueueKey = (_req: Request, res: Response) => {
  const key = offlineQueuePublicKey();
  if (!key) return res.status(503).json({ error: 'La firma sin conexión no está configurada en el servidor.', code: 'OFFLINE_QUEUE_NOT_CONFIGURED' });
  return res.status(200).json({
    ...key,
    limits: {
      maxSignatures: config.offlineQueueMaxSignatures,
      maxHours: config.offlineSignatureMaxHours,
      maxClockSkewMs: OFFLINE_MAX_CLOCK_SKEW_MS,
    },
  });
};

/** ADR-0010: IT reintenta el sellado de un documento en SEAL_ERROR (pasa a PENDING_TIMESTAMP y lo recoge el cron). */
export const retrySeal = async (req: Request, res: Response) => {
  const tenantId = req.tenantId;
  const operatorId = req.operatorId;
  if (!tenantId || !operatorId) return res.status(401).json({ error: 'Sesión no válida.' });
  try {
    const { SignatureService } = await import('../../services/signature.service');
    await SignatureService.retrySealError(req.params.id, tenantId, operatorId);
    return res.status(202).json({ message: 'Sellado reintentado: el documento queda pendiente y se completará en unos minutos.' });
  } catch (error: unknown) {
    return sendError(res, error, 'No se pudo reintentar el sellado.');
  }
};

export const deleteDocument = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const operatorId = req.operatorId || 'UNKNOWN';
    const tenantId = req.tenantId;

    if (!tenantId) return res.status(401).json({ error: 'Tenant requerido.' });

    // T-00.6: el actor sale del rol autenticado (la ruta solo admite IT; el SuperAdmin que suplanta, también IT)
    await DocumentService.deleteDocument(id, tenantId, actorForRole(req.currentUser?.role, operatorId));

    return res.status(200).json({ message: 'Documento eliminado exitosamente.' });
  } catch (error: unknown) {
    return sendError(res, error, 'Error al eliminar el documento.');
  }
};

export const downloadDocument = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const tenantId = req.tenantId;
    const operatorId = req.operatorId;
    if (!tenantId || !operatorId) return res.status(401).json({ error: 'Sesión no válida.' });

    await assertPinForSignedDocument(tenantId, id, req.authenticatedAt); // SEC-7
    const { absolutePath, downloadName } = await DocumentService.getDownloadFile(id, tenantId);
    await audit({ tenantId, eventType: 'DOCUMENT_DOWNLOADED', operatorId, documentId: id, description: 'Documento descargado.' });
    // El nombre legible (con datos del paciente si la plantilla lo pide) solo va en la cabecera, nunca en disco
    res.setHeader('Content-Disposition', FilenameUtils.contentDisposition(downloadName));
    return res.sendFile(absolutePath);
  } catch (error: unknown) {
    return sendError(res, error, 'Error interno al intentar descargar el documento.');
  }
};

export const printDocument = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const tenantId = req.tenantId;
    const operatorId = req.operatorId;
    if (!tenantId || !operatorId) return res.status(401).json({ error: 'Sesión no válida.' });

    await DocumentService.printDocument(id, tenantId);
    await audit({ tenantId, eventType: 'DOCUMENT_PRINTED', operatorId, documentId: id, description: 'Documento enviado a imprimir.' });
    return res.status(200).json({ message: 'Documento enviado a imprimir exitosamente.' });
  } catch (error: unknown) {
    return sendError(res, error, 'Error interno al intentar imprimir el documento.');
  }
};

/**
 * POST /api/documents/revocations — B5: genera el documento de revocación de un consentimiento firmado.
 * Body: { documentId } (listado de firmados) o { csv } (el código de la copia del paciente).
 */
export const createRevocation = async (req: Request, res: Response) => {
  const tenantId = req.tenantId;
  const operatorId = req.operatorId;
  if (!tenantId || !operatorId) return res.status(401).json({ error: 'Sesión no válida.' });
  try {
    const document = await RevocationService.createRevocation({ tenantId, actor: actorForRole(req.currentUser?.role, operatorId), documentId: req.body?.documentId, csv: req.body?.csv });
    SocketService.emitDocument(tenantId, 'document:new', document);
    return res.status(201).json({ message: 'Documento de revocación creado: está en la bandeja para que el paciente lo firme.', document });
  } catch (error: unknown) {
    return sendError(res, error, 'No se pudo crear la revocación.');
  }
};