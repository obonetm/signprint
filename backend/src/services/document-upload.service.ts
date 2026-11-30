import crypto from 'crypto';
import fs from 'fs';
import { toJsonOrNull } from '../lib/json-column';
import { AppError } from '../errors';
import prisma from '../lib/prisma';
import { DocumentIntelligenceService } from './document-intelligence.service';
import { appendAuditEntry, withAuditTransaction, type AuditEntry } from './audit.service';
import { uploadDocumentSchema } from '../schemas/document.schema';
import { logger } from '../lib/logger';
import { config } from '../config-schema';
import { createDocument, DocumentEvent, type DocumentActor } from '../domain/documentState';

interface UploadParams {
  tenantId: string;
  originPc: string;
  filename: string;
  templateId?: string;
  filePath: string;
  fileStorageName: string;
  /** D1: identificador del documento en el sistema que lo crea por la API (único por departamento) */
  externalId?: string;
  /** D1: datos del paciente que envía el HIS (JSON como el de Document Intelligence); tienen prioridad */
  patientMetadata?: string;
  /**
   * T-00.6: quién lo sube (agente, panel o integración) y operador de la auditoría (ADR-0009: el real:
   * `INGESTA-LOCAL` para el agente, el operatorId del token en el panel y `API:<clave>` en la API v1).
   */
  actor: DocumentActor;
  /**
   * T-05.3b: subida del agente (mTLS): su Idempotency-Key ("sha256-<hex>") activa la comprobación del hash y el rechazo
   * de duplicados, y `sourceAgent` es el agentId de su certificado. Las subidas del panel y de la API v1 no lo llevan.
   */
  agentUpload?: { idempotencyKey: string; sourceAgent: string };
}

export class DocumentUploadService {
  
  /**
   * Valida el payload de entrada contra el schema de Zod. multer ya ha escrito el PDF en disco: si los datos
   * no son válidos se borra (filePath) antes de propagar el error, para no dejar un PDF huérfano (L9).
   */
  static async validatePayload(payload: unknown, filePath?: string) {
    try {
      return uploadDocumentSchema.parse(payload);
    } catch (error) {
      if (filePath) await this.discardUpload(filePath);
      throw error;
    }
  }

  /** Borra el PDF subido que no llegó a registrarse. Un fallo al borrar no oculta el error original. */
  static async discardUpload(filePath: string): Promise<void> {
    await fs.promises.unlink(filePath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') logger.error({ err: error }, '[Upload] No se pudo borrar el PDF descartado');
    });
  }

  private static async validatePdfMagicNumber(filePath: string): Promise<boolean> {
    let handle;
    try {
      handle = await fs.promises.open(filePath, 'r');
      const buffer = Buffer.alloc(4);
      const { bytesRead } = await handle.read(buffer, 0, 4, 0);
      if (bytesRead < 4) return false;
      
      // Check for '%PDF'
      return (buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46);
    } catch {
      return false;
    } finally {
      if (handle) await handle.close();
    }
  }

  /** SHA-256 del archivo en disco (en flujo, sin cargarlo en memoria). */
  private static sha256OfFile(filePath: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      fs.createReadStream(filePath).on('data', chunk => hash.update(chunk)).on('error', reject).on('end', () => resolve(hash.digest('hex')));
    });
  }

  /** Valida el formato `sha256-<64 hex>` y que coincida con el archivo recibido (si no, se subió truncado o alterado). */
  private static async verifyIdempotencyKey(key: string, filePath: string): Promise<string> {
    const match = /^sha256-([0-9a-f]{64})$/.exec(key);
    if (!match) throw new AppError('Idempotency-Key no válida (se espera sha256-<hex>).', 400, 'INVALID_IDEMPOTENCY_KEY');
    const actual = await this.sha256OfFile(filePath);
    if (actual !== match[1]) {
      throw new AppError('El SHA-256 del archivo no coincide con la Idempotency-Key.', 422, 'HASH_MISMATCH');
    }
    return actual;
  }

  /**
   * Ejecuta el motor de reglas para asignar una plantilla si no se especificó.
   */
  private static async resolveTemplateByRules(tenantId: string, originPc: string, filename: string): Promise<string | null> {
    const rules = await prisma.templateRule.findMany({
      where: { template: { tenantId } }
    });

    for (const rule of rules) {
      if (rule.originPc && rule.originPc === originPc) {
        return rule.templateId;
      }
      if (rule.keyword && filename.toLowerCase().includes(rule.keyword.toLowerCase())) {
        return rule.templateId;
      }
    }
    return null;
  }

  /**
   * Orquesta todo el proceso de subida, extracción e inserción
   */
  static async processUpload(params: UploadParams) {
    try {
      return await this.registerUpload(params);
    } catch (error) {
      // Sin documento en BD (PDF inválido, plantilla inexistente, fallo de la transacción...) no queda archivo
      await this.discardUpload(params.filePath);
      throw error;
    }
  }

  private static async registerUpload(params: UploadParams) {
    const { tenantId, originPc, filename, templateId, filePath, fileStorageName, externalId, patientMetadata } = params;
    const { actor } = params;

    if (externalId && await prisma.document.findFirst({ where: { tenantId, externalId }, select: { id: true } })) {
      throw new AppError('Ya existe un documento con ese externalId en el departamento.', 409, 'DUPLICATE_EXTERNAL_ID');
    }

    // 1. Validar Magic Number (sin cargar todo a memoria)
    const isValidPdf = await this.validatePdfMagicNumber(filePath);
    if (!isValidPdf) {
      throw new AppError('El archivo subido no es un PDF válido.', 415, 'INVALID_PDF_FORMAT');
    }

    // 1b. T-05.3b: con Idempotency-Key el servidor recalcula el SHA-256, comprueba que coincide con el declarado y
    // rechaza (409) el mismo PDF del mismo agente dentro de la ventana de duplicados
    let contentSha256: string | null = null;
    if (params.agentUpload) {
      contentSha256 = await this.verifyIdempotencyKey(params.agentUpload.idempotencyKey, filePath);
      const since = new Date(Date.now() - config.uploadDuplicateWindowMinutes * 60_000);
      const duplicate = await prisma.document.findFirst({
        where: { tenantId, sourceAgent: params.agentUpload.sourceAgent, contentSha256, createdAt: { gte: since } },
        select: { id: true },
      });
      if (duplicate) {
        throw new AppError('Este PDF ya fue recibido de este agente.', 409, 'DUPLICATE_UPLOAD');
      }
    }

    // 2. Rule Engine (Motor de Reglas)
    let resolvedTemplateId: string | null = templateId || null;
    if (!resolvedTemplateId) {
      resolvedTemplateId = await this.resolveTemplateByRules(tenantId, originPc, filename);
    }

    // 3. Document Intelligence
    let matchReason = '';
    let extractedMetadata: string | null = null;
    let intelligenceFailed = false;
    let intelligenceErrorMsg = '';
    
    try {
      const fileBuffer = await fs.promises.readFile(filePath);
      const extractedText = await DocumentIntelligenceService.parsePdfText(fileBuffer);

      extractedMetadata = patientMetadata ?? DocumentIntelligenceService.extractPatientData(extractedText);

      if (!resolvedTemplateId) {
        const templates = await prisma.template.findMany({
          where: { tenantId },
          include: { rules: true }
        });
        const matchResult = DocumentIntelligenceService.findMatchingTemplate(extractedText, templates);
        
        if (matchResult) {
          resolvedTemplateId = matchResult.template.id;
          matchReason = matchResult.reason;
        }
      }
    } catch (error: unknown) {
      intelligenceFailed = true;
      if (error instanceof Error) {
        intelligenceErrorMsg = error.message;
      } else {
        intelligenceErrorMsg = String(error);
      }
      logger.error({ err: error }, '[DocIntelligence] [CRÍTICO] Fallo en la extracción de texto/metadatos');
    }

    // 4. Device Pairing Lookup
    const mapping = await prisma.deviceMapping.findUnique({
      where: {
        tenantId_originPc: { tenantId, originPc }
      }
    });
    const deviceGroup = mapping?.kioskGroup || null;

    // 5. Inserción en Prisma: documento y eventos de auditoría en la misma transacción (cadena M10).
    // T-00.6: createDocument fija el estado inicial (PENDING) y registra DOCUMENT_RECEIVED
    const receivedDescription = `Documento recibido desde ${originPc}. ${resolvedTemplateId ? (matchReason || 'Plantilla identificada automáticamente.') : 'Requiere asignación manual.'}`;
    const followUpEvents: Omit<AuditEntry, 'documentId'>[] = [];

    if (intelligenceFailed) {
      followUpEvents.push({
        tenantId,
        eventType: 'INTELLIGENCE_FAILED',
        operatorId: 'SYSTEM',
        description: `Fallo crítico en Document Intelligence al extraer metadatos: ${intelligenceErrorMsg}`
      });
    }

    const document = await withAuditTransaction(tenantId, async (tx) => {
      const { created } = await createDocument(tx, DocumentEvent.UPLOAD, actor, {
        tenantId,
        originPc,
        filename,
        templateId: resolvedTemplateId,
        pdfFilePath: fileStorageName,
        extractedMetadata: toJsonOrNull(extractedMetadata),
        deviceGroup,
        externalId: externalId ?? null,
        contentSha256,
        sourceAgent: params.agentUpload?.sourceAgent ?? null,
      }, receivedDescription);
      for (const event of followUpEvents) {
        await appendAuditEntry(tx, { ...event, documentId: created.id });
      }
      return tx.document.findUniqueOrThrow({
        where: { id: created.id },
        include: {
          auditLogs: true,
          template: true
        }
      });
    });

    return document;
  }
}
