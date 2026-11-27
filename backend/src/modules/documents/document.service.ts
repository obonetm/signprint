import { DocumentRepository } from './document.repository';
import { DocumentUploadService } from '../../services/document-upload.service';
import { SignatureService } from '../../services/signature.service';
import { PrintService } from '../../services/print.service';
import { SignatureElement } from '../../types/signature';
import { SocketService } from '../../services/socket.service';
import { BiometricKeyService } from '../../services/biometric-key.service';
import { FilenameUtils } from '../../utils/filename.utils';
import path from 'path';
import fs from 'fs';
import { logger } from '../../lib/logger';

const UPLOADS_DIR = path.join(process.cwd(), 'uploads');

export class DocumentService {
  static async getDocuments(tenantId: string, filters: { status?: string; deviceGroup?: string; limit: number; cursor?: string }) {
    return DocumentRepository.findMany(tenantId, filters);
  }

  static async processUpload(tenantId: string, body: unknown, file: Express.Multer.File) {
    // 1. Zod Validation & Sanitization
    const validatedBody = await DocumentUploadService.validatePayload(body, file.path);

    // 2. Delegate to specialized Upload Service
    const document = await DocumentUploadService.processUpload({
      tenantId,
      originPc: validatedBody.originPc,
      filename: validatedBody.filename,
      templateId: validatedBody.templateId,
      filePath: file.path,
      fileStorageName: path.join(tenantId, 'pending', file.filename)
    });

    SocketService.emitDocument(tenantId, 'document:new', document);

    return document;
  }

  static async assignTemplate(id: string, tenantId: string, templateId: string, operatorId: string) {
    const existing = await DocumentRepository.findById(id, tenantId);
    if (!existing) {
      throw Object.assign(new Error('Documento no encontrado o acceso denegado.'), { statusCode: 404 });
    }
    const document = await DocumentRepository.assignTemplate(id, tenantId, templateId, operatorId);
    SocketService.emitDocument(tenantId, 'document:updated', document);
    return document;
  }

  static async claimDocument(id: string, tenantId: string, tabletId: string, operatorId: string) {
    const result = await DocumentRepository.claimDocument(id, tenantId, tabletId, operatorId);
    SocketService.emitDocument(tenantId, 'document:locked', result.updatedDocument);
    return result;
  }

  static async releaseDocument(id: string, tenantId: string, operatorId: string, isIT: boolean) {
    const document = await DocumentRepository.releaseDocument(id, tenantId, operatorId, isIT);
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
    consentDecision?: unknown
  ) {
    // ── Validaciones de entrada ──────────────────────────────────────
    // B4: con la negativa verbal puede no haber ninguna firma ni valor (pero sí una lista)
    if (!elements || !Array.isArray(elements) || (elements.length === 0 && (consentDecision === undefined || consentDecision === null))) {
      throw Object.assign(new Error('El array de elementos es obligatorio y no puede estar vacío.'), { statusCode: 400 });
    }

    for (const el of elements) {
      if (!el.tipo || el.valor === undefined || el.x === undefined || el.y === undefined || el.width === undefined || el.height === undefined || el.pagina === undefined) {
        throw Object.assign(new Error('Todos los elementos deben contener tipo, valor, x, y, width, height y pagina.'), { statusCode: 400 });
      }
      if (!['firma', 'texto', 'checkbox'].includes(el.tipo)) {
        throw Object.assign(new Error(`Tipo de elemento no soportado: ${String(el.tipo)}.`), { statusCode: 400 });
      }
      const geometry = [el.x, el.y, el.width, el.height];
      if (geometry.some(n => typeof n !== 'number' || !Number.isFinite(n)) || !Number.isInteger(el.pagina) || el.pagina < 1) {
        throw Object.assign(new Error('Coordenadas, dimensiones o número de página inválidos en un elemento.'), { statusCode: 400 });
      }
      if (el.campoId !== undefined && (typeof el.campoId !== 'string' || !/^[\w-]{1,100}$/.test(el.campoId))) {
        throw Object.assign(new Error('Identificador de campo inválido en un elemento.'), { statusCode: 400 });
      }
      if (el.tipo === 'firma') {
        if (typeof el.valor !== 'string' || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(el.valor)) {
          throw Object.assign(new Error('Formato inválido para firma: se espera un data URL de imagen Base64 limpio.'), { statusCode: 400 });
        }
      }
    }

    if (encryptedVector) {
      BiometricKeyService.validateEnvelope(encryptedVector);
    }

    const result = await SignatureService.processSignature(id, tenantId, elements, version, encryptedVector, operatorId, tabletId, evidenceJustification, privacyNoticeSha256, signers, handoff, consentDecision);
    SocketService.emitDocument(tenantId, 'document:completed', result.updatedDocument);
    return result;
  }

  /** Cancela un documento pendiente. `auditDescription` sustituye el texto de auditoría por defecto (p. ej. la API v1). */
  static async deleteDocument(id: string, tenantId: string, operatorId: string, auditDescription?: string) {
    const document = await DocumentRepository.findById(id, tenantId);
    if (!document) {
      throw Object.assign(new Error('Documento no encontrado o no pertenece a su departamento.'), { statusCode: 404 });
    }

    const deletedDoc = await DocumentRepository.softDelete(id, document.tenantId, operatorId, auditDescription);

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
      throw Object.assign(new Error('Documento no encontrado o no pertenece a este tenant.'), { statusCode: 404 });
    }

    const filePath = document.signedPdfPath || document.pdfFilePath;
    if (!filePath) {
      throw Object.assign(new Error('Ruta de archivo no disponible.'), { statusCode: 404 });
    }
    if (filePath.includes('..')) {
      throw Object.assign(new Error('Ruta de archivo inválida.'), { statusCode: 400 });
    }

    const absolutePath = path.join(UPLOADS_DIR, filePath);
    const exists = await fs.promises.access(absolutePath).then(() => true).catch(() => false);
    if (!exists) {
      throw Object.assign(new Error('El archivo físico no existe en el servidor.'), { statusCode: 404 });
    }

    return { absolutePath, downloadName: FilenameUtils.downloadFilename(document) };
  }

  static async printDocument(id: string, tenantId: string) {
    const document = await DocumentRepository.findById(id, tenantId);
    if (!document) {
      throw Object.assign(new Error('Documento no encontrado o no pertenece a este tenant.'), { statusCode: 404 });
    }

    const absolutePath = await this.getDownloadPath(id, tenantId);
    await PrintService.printDocument(tenantId, absolutePath, document.originPc);
  }
}
