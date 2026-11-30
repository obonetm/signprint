import { DocumentRepository } from './document.repository';
import { DocumentUploadService } from '../../services/document-upload.service';
import { SignatureService } from '../../services/signature.service';
import { PrintService } from '../../services/print.service';
import { SignatureElement } from '../../types/signature';
import { SocketService } from '../../services/socket.service';
import { BiometricKeyService } from '../../services/biometric-key.service';
import { parseClientContext } from '../../services/sign-client-context';
import { FilenameUtils } from '../../utils/filename.utils';
import path from 'path';
import fs from 'fs';
import { logger } from '../../lib/logger';
import { AppError } from '../../errors';
import type { DocumentActor } from '../../domain/documentState';
import type { DocumentStatus } from '../../constants';

const UPLOADS_DIR = path.join(process.cwd(), 'uploads');

export class DocumentService {
  static async getDocuments(tenantId: string, filters: { status?: DocumentStatus; deviceGroup?: string; limit: number; cursor?: string }) {
    return DocumentRepository.findMany(tenantId, filters);
  }

  /**
   * Subida de un PDF: la usan el agente o el panel y la API v1 (esta añade `extra`). Valida, registra, avisa por
   * socket y, si algo falla, borra el PDF que multer ya escribió.
   */
  static async processUpload(
    tenantId: string,
    body: unknown,
    file: Express.Multer.File,
    actor: DocumentActor,
    extra: { externalId?: string; patientMetadata?: string; agentUpload?: { idempotencyKey: string; sourceAgent: string } } = {},
  ) {
    // 1. Zod Validation & Sanitization
    const validatedBody = await DocumentUploadService.validatePayload(body, file.path);

    // 2. Delegate to specialized Upload Service
    const document = await DocumentUploadService.processUpload({
      tenantId,
      originPc: validatedBody.originPc,
      filename: validatedBody.filename,
      templateId: validatedBody.templateId,
      filePath: file.path,
      fileStorageName: path.join(tenantId, 'pending', file.filename),
      actor,
      ...extra,
    });

    SocketService.emitDocument(tenantId, 'document:new', document);

    return document;
  }

  static async assignTemplate(id: string, tenantId: string, templateId: string, operatorId: string) {
    const existing = await DocumentRepository.findById(id, tenantId);
    if (!existing) {
      throw new AppError('Documento no encontrado o acceso denegado.', 404);
    }
    const document = await DocumentRepository.assignTemplate(id, tenantId, templateId, operatorId);
    SocketService.emitDocument(tenantId, 'document:updated', document);
    return document;
  }

  static async claimDocument(id: string, tenantId: string, tabletId: string, actor: DocumentActor) {
    const result = await DocumentRepository.claimDocument(id, tenantId, tabletId, actor);
    SocketService.emitDocument(tenantId, 'document:locked', result.updatedDocument);
    return result;
  }

  static async releaseDocument(id: string, tenantId: string, actor: DocumentActor) {
    const document = await DocumentRepository.releaseDocument(id, tenantId, actor);
    SocketService.emitDocument(tenantId, 'document:updated', document);
    return document;
  }

  static async processSignature(
    id: string,
    tenantId: string,
    elements: SignatureElement[],
    version?: number,
    encryptedVector?: string,
    operatorId?: string,
    tabletId?: string,
    evidenceJustification?: unknown,
    privacyNoticeSha256?: unknown,
    signers?: unknown,
    handoff?: unknown,
    consentDecision?: unknown,
    actorRole?: string,
    clientContext?: unknown
  ) {
    // ── Validaciones de entrada ──────────────────────────────────────
    // B4: con la negativa verbal puede no haber ninguna firma ni valor (pero sí una lista)
    if (!elements || !Array.isArray(elements) || (elements.length === 0 && (consentDecision === undefined || consentDecision === null))) {
      throw new AppError('El array de elementos es obligatorio y no puede estar vacío.', 400);
    }

    for (const el of elements) {
      if (!el.tipo || el.valor === undefined || el.x === undefined || el.y === undefined || el.width === undefined || el.height === undefined || el.pagina === undefined) {
        throw new AppError('Todos los elementos deben contener tipo, valor, x, y, width, height y pagina.', 400);
      }
      if (!['firma', 'texto', 'checkbox'].includes(el.tipo)) {
        throw new AppError(`Tipo de elemento no soportado: ${String(el.tipo)}.`, 400);
      }
      const geometry = [el.x, el.y, el.width, el.height];
      if (geometry.some(n => typeof n !== 'number' || !Number.isFinite(n)) || !Number.isInteger(el.pagina) || el.pagina < 1) {
        throw new AppError('Coordenadas, dimensiones o número de página inválidos en un elemento.', 400);
      }
      if (el.campoId !== undefined && (typeof el.campoId !== 'string' || !/^[\w-]{1,100}$/.test(el.campoId))) {
        throw new AppError('Identificador de campo inválido en un elemento.', 400);
      }
      if (el.tipo === 'firma') {
        if (typeof el.valor !== 'string' || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(el.valor)) {
          throw new AppError('Formato inválido para firma: se espera un data URL de imagen Base64 limpio.', 400);
        }
      }
    }

    if (encryptedVector) {
      BiometricKeyService.validateEnvelope(encryptedVector);
    }

    const result = await SignatureService.processSignature(id, tenantId, elements, version, encryptedVector, operatorId, tabletId, evidenceJustification, privacyNoticeSha256, signers, handoff, consentDecision, actorRole, parseClientContext(clientContext));
    // ADR-0010: pendiente de sello o con error de sellado no es «completado»: sale de la bandeja igualmente
    SocketService.emitDocument(tenantId, result.pending ? 'document:updated' : 'document:completed', result.updatedDocument);
    return result;
  }

  /** Cancela un documento pendiente. `auditDescription` sustituye el texto de auditoría por defecto (p. ej. la API v1). */
  static async deleteDocument(id: string, tenantId: string, actor: DocumentActor, auditDescription?: string) {
    const document = await DocumentRepository.findById(id, tenantId);
    if (!document) {
      throw new AppError('Documento no encontrado o no pertenece a su departamento.', 404);
    }

    const deletedDoc = await DocumentRepository.softDelete(id, document.tenantId, actor, auditDescription);

    SocketService.emitDocument(document.tenantId, 'document:updated', deletedDoc);

    // Limpieza asíncrona de archivos físicos
    setImmediate(async () => {
      try {
        if (document.pdfFilePath) {
          const originalPath = path.join(UPLOADS_DIR, document.pdfFilePath);
          await fs.promises.unlink(originalPath).catch(() => {});
        }
        if (document.signedPdfPath) {
          const signedPath = path.join(UPLOADS_DIR, document.signedPdfPath);
          await fs.promises.unlink(signedPath).catch(() => {});
        }
      } catch (err) {
        logger.error({ err }, 'Error al borrar los archivos físicos');
      }
    });

    return { document: deletedDoc, tenantId: document.tenantId };
  }

  static async getDownloadPath(id: string, tenantId: string): Promise<string> {
    return (await this.getDownloadFile(id, tenantId)).absolutePath;
  }

  /** Ruta en disco (UUID) y nombre legible para la descarga, que solo viaja en la cabecera (M9-a). */
  static async getDownloadFile(id: string, tenantId: string): Promise<{ absolutePath: string; downloadName: string }> {
    const document = await DocumentRepository.findById(id, tenantId);
    if (!document) {
      throw new AppError('Documento no encontrado o no pertenece a este tenant.', 404);
    }

    const filePath = document.signedPdfPath || document.pdfFilePath;
    if (!filePath) {
      throw new AppError('Ruta de archivo no disponible.', 404);
    }
    if (filePath.includes('..')) {
      throw new AppError('Ruta de archivo inválida.', 400);
    }

    const absolutePath = path.join(UPLOADS_DIR, filePath);
    const exists = await fs.promises.access(absolutePath).then(() => true).catch(() => false);
    if (!exists) {
      throw new AppError('El archivo físico no existe en el servidor.', 404);
    }

    return { absolutePath, downloadName: FilenameUtils.downloadFilename(document) };
  }

  static async printDocument(id: string, tenantId: string) {
    const document = await DocumentRepository.findById(id, tenantId);
    if (!document) {
      throw new AppError('Documento no encontrado o no pertenece a este tenant.', 404);
    }

    const absolutePath = await this.getDownloadPath(id, tenantId);
    await PrintService.printDocument(tenantId, absolutePath, document.originPc);
  }
}
