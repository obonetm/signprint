import crypto from 'crypto';
import { isDeepStrictEqual } from 'util';
import { reuseJson, toJson } from '../lib/json-column';
import fs from 'fs';
import path from 'path';
import prisma from '../lib/prisma';
import { AppError } from '../errors';
import { logger } from '../lib/logger';
import { DOCUMENT_STATUS, PURGED_FILENAME } from '../constants';
import { appendAuditEntry, withAuditTransaction } from './audit.service';
import { createDocument, DocumentEvent, type DocumentActor } from '../domain/documentState';
import { normalizeVerificationCode } from './verification.service';
import { ensurePrivateDirSync } from '../utils/secure-fs';
import { ENGINE_KEY_REJECTED_MESSAGE, engineFetch, looksLikePdf } from '../lib/engine-client';
import { config } from '../config-schema';

/**
 * Revocación del consentimiento (funcionalidad B5; Ley 41/2002, art. 8.5: «El paciente puede
 * revocar libremente por escrito su consentimiento en cualquier momento»).
 *
 * La revocación es a su vez un documento que el paciente firma: el servidor genera un PDF de una página
 * que identifica el consentimiento revocado (tipo, fecha, CSV y huella), con una plantilla del sistema
 * (firma de quien revoca, motivo opcional, nombre, fecha y firma del profesional). Entra en la bandeja como
 * cualquier otro documento y se firma con el flujo normal (traspaso B3 incluido). Al firmarse, el documento
 * original queda marcado como revocado: su PDF sellado NO se modifica; la revocación consta en el sistema
 * y en su verificación (/verificar).
 */

export const REVOCATION_TEMPLATE_NAME = 'Revocación del consentimiento (sistema)';
const PDF_WIDTH_PT = 595;
/** Las plantillas usan un lienzo de 800 unidades de ancho (TemplateBuilder); el PDF, puntos A4. */
const toUnits = (pt: number) => Math.round(pt * 800 / PDF_WIDTH_PT * 100) / 100;

interface LayoutField {
  id: string;
  type: 'firma' | 'texto' | 'nombre' | 'fecha';
  label: string;
  x: number; y: number; width: number; height: number; // puntos del PDF
  signerRole?: 'PATIENT' | 'PROFESSIONAL';
  filledBy?: 'PATIENT';
}

/** Única fuente de la posición de los campos: el motor dibuja las cajas aquí y la plantilla las usa. */
export const REVOCATION_LAYOUT: LayoutField[] = [
  { id: 'rev-motivo', type: 'texto', label: 'Motivo (opcional)', x: 60, y: 440, width: 475, height: 36, filledBy: 'PATIENT' },
  // Si revoca el representante legal, lo indica aquí (su identificación completa la registra el profesional)
  { id: 'rev-representante', type: 'texto', label: 'Si firma el representante legal: nombre y relación con el paciente', x: 60, y: 500, width: 475, height: 30, filledBy: 'PATIENT' },
  { id: 'rev-firma-paciente', type: 'firma', label: 'Firma de quien revoca', x: 60, y: 560, width: 220, height: 80, signerRole: 'PATIENT' },
  { id: 'rev-nombre-paciente', type: 'nombre', label: 'Nombre', x: 60, y: 660, width: 220, height: 20, signerRole: 'PATIENT' },
  { id: 'rev-firma-profesional', type: 'firma', label: 'Firma del profesional', x: 315, y: 560, width: 220, height: 80, signerRole: 'PROFESSIONAL' },
  { id: 'rev-fecha', type: 'fecha', label: 'Fecha', x: 315, y: 660, width: 120, height: 20 },
];

export function revocationTemplateSchema(): string {
  return JSON.stringify(REVOCATION_LAYOUT.map(f => ({
    id: f.id,
    type: f.type,
    label: f.label,
    x: toUnits(f.x), y: toUnits(f.y), width: toUnits(f.width), height: toUnits(f.height),
    page: 1,
    ...(f.signerRole ? { signerRole: f.signerRole } : {}),
    ...(f.filledBy ? { filledBy: f.filledBy } : {}),
  })));
}

/** Plantilla del sistema del departamento; se (re)escribe con la disposición vigente cada vez que se usa. */
async function ensureRevocationTemplate(tenantId: string): Promise<string> {
  const schemaJson = revocationTemplateSchema();
  const existing = await prisma.template.findFirst({ where: { tenantId, name: REVOCATION_TEMPLATE_NAME }, select: { id: true, schemaJson: true } });
  if (existing) {
    // jsonb normaliza el orden de las claves: se compara el contenido, no el texto
    if (!isDeepStrictEqual(existing.schemaJson, JSON.parse(schemaJson))) {
      await prisma.template.update({ where: { id: existing.id }, data: { schemaJson: toJson(schemaJson), requireFullRead: false } });
    }
    return existing.id;
  }
  const created = await prisma.template.create({ data: { tenantId, name: REVOCATION_TEMPLATE_NAME, schemaJson: toJson(schemaJson) } });
  return created.id;
}

const DATE_FMT = new Intl.DateTimeFormat('es-ES', {
  dateStyle: 'short', timeStyle: 'short', timeZone: config.displayTimezone,
});

async function renderRevocationPdf(body: object): Promise<Buffer> {
  let response: Response;
  try {
    response = await engineFetch('/api/pdf/revocation-form', { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  } catch {
    throw new AppError('El motor de documentos no responde: no se puede generar la revocación ahora. Inténtelo de nuevo.', 503);
  }
  if (!response.ok) {
    const reason = response.status === 401 ? ENGINE_KEY_REJECTED_MESSAGE : await response.text().catch(() => '');
    logger.error({ status: response.status, body: reason }, '[Revocación] El motor no generó el PDF');
    throw new AppError('No se pudo generar el documento de revocación.', 502);
  }
  const pdf = Buffer.from(await response.arrayBuffer());
  // INT-3: el formulario de revocación se guarda como documento pendiente de firma: tiene que ser un PDF
  if (!looksLikePdf(pdf)) {
    logger.error({ bytes: pdf.length }, '[Revocación] El motor devolvió 200 sin un PDF');
    throw new AppError('No se pudo generar el documento de revocación.', 502);
  }
  return pdf;
}

export interface CreateRevocationInput {
  tenantId: string;
  /** T-00.6: profesional o IT que la pide; su operador queda en la auditoría. */
  actor: DocumentActor;
  /** Documento a revocar: por id (listado de firmados) o por su CSV (la copia del paciente). */
  documentId?: unknown;
  csv?: unknown;
}

/** Crea el documento de revocación (PENDIENTE) vinculado al original. */
export async function createRevocation(input: CreateRevocationInput) {
  const { tenantId, actor } = input;
  const { operatorId } = actor;
  let where: { id: string } | { verificationCode: string };
  if (typeof input.documentId === 'string' && /^[\w-]{1,100}$/.test(input.documentId)) {
    where = { id: input.documentId };
  } else {
    const csv = normalizeVerificationCode(input.csv);
    if (!csv) throw new AppError('Indique el documento a revocar o su código seguro de verificación (XXXX-XXXX-XXXX-XXXX).', 400, 'REVOCATION_TARGET_REQUIRED');
    where = { verificationCode: csv };
  }

  const original = await prisma.document.findFirst({
    where: { ...where, tenantId },
    include: { template: { select: { name: true } }, tenant: { select: { name: true } } },
  });
  if (!original) throw new AppError('No hay ningún documento firmado de este departamento con ese código.', 404, 'REVOCATION_TARGET_NOT_FOUND');
  if (original.status !== DOCUMENT_STATUS.COMPLETED) throw new AppError('Solo se puede revocar un documento firmado.', 409, 'REVOCATION_NOT_ALLOWED');
  if (original.revokesDocumentId) throw new AppError('Este documento ya es una revocación: no se puede revocar.', 409, 'REVOCATION_NOT_ALLOWED');
  if (original.consentDecision === 'REJECTED') throw new AppError('En este documento se denegó el consentimiento: no hay nada que revocar.', 409, 'REVOCATION_NOT_ALLOWED');
  if (original.filename === PURGED_FILENAME) throw new AppError('El documento ya no se conserva (plazo de conservación cumplido).', 409, 'REVOCATION_NOT_ALLOWED');
  if (original.revokedAt) throw new AppError(`El consentimiento ya se revocó el ${DATE_FMT.format(original.revokedAt)}.`, 409, 'ALREADY_REVOKED');
  const pending = await prisma.document.findFirst({
    where: { tenantId, revokesDocumentId: original.id, status: { in: [DOCUMENT_STATUS.PENDING, DOCUMENT_STATUS.PROCESSING] } },
    select: { id: true },
  });
  if (pending) throw new AppError('Ya hay una revocación de este documento pendiente de firma en la bandeja.', 409, 'REVOCATION_PENDING');

  const templateId = await ensureRevocationTemplate(tenantId);
  const pdf = await renderRevocationPdf({
    department: original.tenant.name,
    template: original.template?.name ?? null,
    signedAt: original.signedAt ? DATE_FMT.format(original.signedAt) : 'fecha desconocida',
    csv: original.verificationCode,
    sha256: original.signedPdfSha256,
    fields: REVOCATION_LAYOUT.map(f => ({ label: f.label, x: f.x, y: f.y, width: f.width, height: f.height })),
  });

  const dir = path.join(process.cwd(), 'uploads', tenantId, 'pending');
  ensurePrivateDirSync(dir);
  const rel = path.join(tenantId, 'pending', `revocacion-${crypto.randomUUID()}.pdf`);
  await fs.promises.writeFile(path.join(process.cwd(), 'uploads', rel), pdf, { flag: 'wx' });

  try {
    return await withAuditTransaction(tenantId, async (tx) => {
      // T-00.6: createDocument fija el estado inicial (PENDING) y audita la creación en el documento nuevo
      // (DOCUMENT_RECEIVED, evento nuevo: antes solo quedaba la entrada del original). Sin datos del paciente
      const { created } = await createDocument(tx, DocumentEvent.CREATE_REVOCATION, actor, {
        tenantId,
        originPc: original.originPc,
        filename: `Revocacion - ${original.filename}`,
        pdfFilePath: rel,
        templateId,
        // Los datos del paciente del original permiten proponer su identificación al firmar
        extractedMetadata: reuseJson(original.extractedMetadata),
        deviceGroup: original.deviceGroup,
        revokesDocumentId: original.id,
      }, `Documento de revocación generado por el servidor para el consentimiento del documento ${original.id}; pendiente de la firma del paciente.`);
      const document = await tx.document.findUniqueOrThrow({ where: { id: created.id }, include: { template: true } });
      await appendAuditEntry(tx, {
        tenantId,
        documentId: original.id,
        eventType: 'CONSENT_REVOCATION_REQUESTED',
        operatorId,
        description: `Se genera el documento de revocación ${document.id} para este consentimiento; queda pendiente de la firma del paciente.`,
      });
      return document;
    });
  } catch (error) {
    await fs.promises.unlink(path.join(process.cwd(), 'uploads', rel)).catch(() => {});
    throw error;
  }
}

/** Datos del original para la hoja de evidencias de la revocación. */
export async function revocationEvidence(tenantId: string, originalId: string) {
  const original = await prisma.document.findFirst({
    where: { id: originalId, tenantId },
    select: { id: true, verificationCode: true, signedAt: true, signedPdfSha256: true, revokedAt: true, template: { select: { name: true } } },
  });
  if (!original) throw new AppError('El documento que se quiere revocar ya no existe.', 409, 'REVOCATION_TARGET_NOT_FOUND');
  if (original.revokedAt) throw new AppError('El consentimiento de ese documento ya estaba revocado.', 409, 'ALREADY_REVOKED');
  return {
    documentId: original.id,
    csv: original.verificationCode,
    template: original.template?.name ?? null,
    signedAt: original.signedAt?.toISOString() ?? null,
    signedPdfSha256: original.signedPdfSha256,
  };
}
