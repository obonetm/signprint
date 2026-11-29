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

    // Grupo de quiosco (L1): una tablet emparejada solo recibe los documentos de su grupo.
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

    // T-00.6 / ADR-0009: el agente (clave del departamento, marca `isLocalAgent`) o un usuario del panel; la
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
    // T-05.3b: el agente nuevo envía Idempotency-Key (sha256-<hex> del PDF); los clientes anteriores no la envían
    const rawKey = req.headers['idempotency-key'];
    const idempotencyKey = typeof rawKey === 'string' && req.isLocalAgent ? rawKey : undefined;
    // T-05.2b: con certificado de agente (mTLS) la Idempotency-Key es obligatoria y el agente de origen es el del certificado
    if (req.agentId && !idempotencyKey) {
      await DocumentUploadService.discardUpload(req.file.path);
      return res.status(400).json({ error: 'Falta la cabecera Idempotency-Key (sha256-<hex> del PDF).' });
    }
    const document = await DocumentService.processUpload(req.tenantId, req.body, req.file, actor, { idempotencyKey, sourceAgent: req.agentId });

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
  // H-2: con token de dispositivo la tablet es la del token (la que luego tendrá que firmar), no la del cuerpo.
  // Sin él (clientes anteriores) se acepta la del cuerpo, pero esa tablet no podrá firmar sin su token.
  const rawDevice = req.headers['x-device-token'];
  const device = typeof rawDevice === 'string' && req.tenant ? decodeDeviceToken(rawDevice, req.tenant) : null;
  const tabletId = device?.tabletId ?? (typeof req.body?.tabletId === 'string' ? req.body.tabletId.slice(0, 64) : undefined);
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

export const processSignature = async (req: Request, res: Response) => {
  const { id } = req.params;
  const { elements, version, encryptedVector, evidenceJustification, privacyNoticeSha256, signers, handoff, consentDecision } = req.body;
  const tenantId = req.tenantId;

  const operatorId = req.operatorId;
  if (!tenantId || !operatorId) return res.status(401).json({ error: 'Sesión no válida.' });

  try {
    const { updatedDocument, auditLog, signedRelPath, pending } = await DocumentService.processSignature(
      id,
      tenantId,
      elements,
      version !== undefined ? Number(version) : undefined,
      encryptedVector,
      operatorId,
      res.locals.tabletId, // requireTabletDevice (H-2)
      evidenceJustification, // A3: solo si la plantilla admite firmar por debajo del nivel mínimo
      privacyNoticeSha256, // F7: qué texto informativo mostró la tablet
      signers, // B1: identificación de cada firmante distinto del profesional
      handoff, // B3: cómo fue el turno de cada firmante con la tablet bloqueada
      consentDecision, // B4: negativa del paciente o su representante
      req.currentUser?.role // T-00.6: el actor de la máquina de estados sale del rol autenticado
    );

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