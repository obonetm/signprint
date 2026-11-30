import { runAsTenant } from '../lib/tenant-context';
import { jsonText, toJson } from '../lib/json-column';
import { forEachTenant } from '../lib/tenant-jobs';
import fs from 'fs';
import path from 'path';
import prisma from '../lib/prisma';
import type { SignatureElement } from '../types/signature';
import { TsaService, TSA_UNAVAILABLE_MARK, TSA_NOT_CONFIGURED_MARK, TEST_CERTIFICATE_MARK, type SignedPdf } from './tsa.service';
import { buildEvidenceRecord, type BiometricBindingStatus } from './evidence-sheet';
import { describeTablet } from './device-registry.service';
import { FilenameUtils } from '../utils/filename.utils';
import { appendAuditEntry, withAuditTransaction } from './audit.service';
import { AppError } from '../errors';
import { EMPTY_CLIENT_CONTEXT, type SignClientContext } from './sign-client-context';
import { logger } from '../lib/logger';
import { DOCUMENT_STATUS, SEAL_VALIDATION_FAILED_CODE, TSA_UNAVAILABLE_CODE } from '../constants';
import {
  actorForRole, DocumentActorKind, DocumentEvent, resolveTransition, SYSTEM_CRON_ACTOR, transition,
  type DocumentActor, type DocumentRef, type TransitionWhere,
} from '../domain/documentState';
import { decryptString, encryptString } from '../utils/crypto';
import { errorCode } from '../utils/unknown';
import { BiometricKeyService } from './biometric-key.service';
import { assertBindingMatches, fileSha256, sha256Hex, signatureHashes } from './biometric-binding';
import { alignPolicies, evaluateEvidence, parseFieldPolicies, type EvidenceDecision } from './evidence-policy';
import { deriveSlots, resolveSigners, SIGNER_ROLE_LABEL, type ResolvedSlot } from './signer-slots';
import { composeEngineElements } from './template-fields';
import type { EvidenceSummary } from './evidence-level';
import { generateVerificationCode, verificationUrl } from './verification.service';
import { applyHandoffPolicy, handoffAuditText, parseHandoffs } from './handoff';
import { consentAuditText, finalizeConsentDecision, parseConsentDecision } from './consent-decision';
import { revocationEvidence } from './revocation.service';

const UPLOADS_DIR = path.join(process.cwd(), 'uploads');

function conflictError(): Error {
  return new AppError('Conflicto de concurrencia: la versión del documento ha cambiado. Recargue y vuelva a intentarlo.', 409);
}

function biometricAuditText(status: BiometricBindingStatus, encryptedVector?: string): string {
  if (status === 'none' || !encryptedVector) return 'Sin vector biométrico.';
  const envelopeHash = sha256Hex(encryptedVector);
  return status === 'bound'
    ? `Vector biométrico vinculado al documento (sobre v2, SHA-256 ${envelopeHash}).`
    : `Vector biométrico SIN vinculación (sobre v1, documento reclamado antes de la actualización; SHA-256 ${envelopeHash}).`;
}

function evidenceAuditText(decision: EvidenceDecision): string {
  if (decision.fields.length === 0) return '';
  const parts = decision.fields.map(f =>
    `firma ${f.field} ${f.level ?? 'sin datos'}${f.required ? ` (mínimo ${f.required})` : ''}`);
  return `Nivel de evidencia: ${parts.join('; ')}.`;
}

/** Solo roles y cómo se identificó cada uno: los nombres y documentos no van a la auditoría (están en SignatureSlot). */
function signersAuditText(slots: ResolvedSlot[]): string {
  const parts = slots.map(s => {
    const label = SIGNER_ROLE_LABEL[s.role];
    if (s.status === 'NOT_SIGNED') return `${label} (opcional, no firmó)`;
    if (s.role === 'PROFESSIONAL') return `${label} (sesión de ${s.operatorId})`;
    return s.identity ? `${label} (identificado: ${s.identity.method.toLowerCase()})` : `${label} (identidad no registrada)`;
  });
  return `Firmantes: ${parts.join('; ')}.`;
}

type SignableDocument = NonNullable<Awaited<ReturnType<typeof findDocument>>>;
type ConsentDecision = ReturnType<typeof finalizeConsentDecision> | null;
type Revokes = Awaited<ReturnType<typeof revocationEvidence>> | null;

function findDocument(documentId: string, tenantId: string) {
  return prisma.document.findFirst({ where: { id: documentId, tenantId }, include: { template: true } });
}

/** Paso 1: el documento existe, está en PROCESSING y lo firma quien lo reclamó, en la tablet que lo reclamó. */
async function loadSignableDocument(
  documentId: string, tenantId: string, operatorId?: string, tabletId?: string, expectedVersion?: number,
): Promise<{ signableDocument: SignableDocument; operatorId: string; tabletId: string }> {
  const document = await findDocument(documentId, tenantId);
  if (!document) {
    throw new AppError('Documento no encontrado.', 404);
  }
  if (document.status !== DOCUMENT_STATUS.PROCESSING) {
    throw new AppError(`El documento no puede ser firmado en este momento. Estado actual: ${document.status}.`, 409, 'DOCUMENT_NOT_SIGNABLE');
  }
  // Solo firma quien reclamó el documento: la firma y su auditoría se atribuyen a ese profesional
  // (no repudio). Otro operador debe liberar el documento y volver a reclamarlo.
  if (!operatorId || document.lockedByOperatorId !== operatorId) {
    throw new AppError('Este documento fue reclamado por otro profesional. Solo quien lo reclamó puede firmarlo.', 403);
  }
  // H-2: y solo desde la tablet que lo reclamó (su token de dispositivo), no con un JWT copiado a otro equipo
  if (!tabletId || document.lockedByTabletId !== tabletId) {
    throw new AppError('Este documento se abrió en otra tablet. Solo puede firmarse en la tablet que lo reclamó.', 403, 'TABLET_MISMATCH');
  }
  // Fallo rápido (sin coste): la comprobación definitiva de versión es atómica y
  // ocurre en la transacción, una vez generado el PDF.
  if (expectedVersion !== undefined && document.version !== expectedVersion) {
    throw conflictError();
  }
  return { signableDocument: document, operatorId, tabletId };
}

/** Paso 2: el PDF original en disco. Sin caer en document.filename: es el nombre original, que puede llevar datos del paciente (M9-a). */
async function originalPdfPath(document: SignableDocument): Promise<string> {
  const pdfFullPath = document.pdfFilePath ? path.join(UPLOADS_DIR, document.pdfFilePath) : null;
  if (!pdfFullPath || await fs.promises.access(pdfFullPath).then(() => false).catch(() => true)) {
    logger.error(`[SignatureService] PDF original no encontrado en disco para el documento ${document.id}`);
    throw new AppError('El archivo PDF original no está disponible en el servidor.', 422);
  }
  return pdfFullPath;
}

/**
 * Paso 2.5 (A2): vinculación del vector biométrico. Reclamado después de A2 (hay nonce): un vector solo se acepta en
 * sobre v2 ligado a este reclamo, a este PDF y a estas imágenes de firma. Reclamado antes (sin nonce): se admite un
 * sobre v1 (p. ej. firmas offline encoladas durante la actualización) y la auditoría lo indica.
 */
async function checkBiometricBinding(
  document: SignableDocument, tenantId: string, encryptedVector: string | undefined, originalSha256: string, imageHashes: string[],
): Promise<{ bindingStatus: BiometricBindingStatus; evidence: EvidenceSummary[] | null; biometricKeyId: string | null }> {
  if (!encryptedVector) return { bindingStatus: 'none', evidence: null, biometricKeyId: null };
  const envelope = BiometricKeyService.validateEnvelope(encryptedVector);
  // A5: cifrado con la clave vigente del departamento (o una sustituida dentro del periodo de gracia)
  await BiometricKeyService.assertKeyAccepted(envelope.keyId, tenantId);
  const biometricKeyId = envelope.keyId ?? null;
  if (envelope.binding) {
    assertBindingMatches(envelope.binding, {
      documentId: document.id,
      documentSha256: originalSha256,
      nonceHash: document.signNonceHash,
      signatureSha256: imageHashes,
    });
    return { bindingStatus: 'bound', evidence: envelope.binding.evidence, biometricKeyId };
  }
  if (document.signNonceHash) {
    throw new AppError(
      'El vector biométrico no está vinculado al documento. Recargue la aplicación de la tablet y vuelva a firmar.',
      422,
      'BIOMETRIC_BINDING_REQUIRED'
    );
  }
  return { bindingStatus: 'legacy', evidence: null, biometricKeyId };
}

/** Pasos 4 y 5: el PDF firmado se escribe ANTES de confirmar en BD, así un COMPLETED siempre tiene su archivo.
 * 'wx' evita pisar un archivo existente, de modo que el borrado de limpieza solo afecta al propio. */
async function writeSignedPdf(tenantId: string, documentId: string, pdf: Buffer) {
  const { signedRelPath, signedFullPath } = await FilenameUtils.generateSignedFilename(tenantId);
  try {
    await fs.promises.writeFile(signedFullPath, pdf, { flag: 'wx' });
  } catch (error: unknown) {
    if (errorCode(error) === 'EEXIST') {
      throw conflictError();
    }
    throw error;
  }
  logger.info({ documentId, bytes: pdf.length }, '[SignatureService] PDF final guardado');
  return { signedRelPath, signedFullPath };
}

type AuditTx = Parameters<Parameters<typeof withAuditTransaction>[1]>[0];

/** B1: un registro por firmante (con su identificación), en la misma transacción. */
async function createSignatureSlots(tx: AuditTx, tenantId: string, documentId: string, slots: ResolvedSlot[], tabletId: string | undefined, signedAt: Date) {
  for (const slot of slots) {
    await tx.signatureSlot.create({
      data: {
        tenantId,
        documentId,
        order: slot.order,
        role: slot.role,
        required: slot.required,
        status: slot.status,
        fieldNumbers: slot.fieldNumbers.join(','),
        signerName: slot.identity?.name ?? null,
        signerIdType: slot.identity?.idType ?? null,
        signerIdNumber: slot.identity?.idNumber ?? null,
        identificationMethod: slot.identity?.method ?? null,
        relation: slot.identity?.relation ?? null,
        operatorId: slot.operatorId,
        tabletId: slot.status === 'SIGNED' ? tabletId : null,
        evidenceLevel: slot.evidenceLevel,
        signedAt: slot.status === 'SIGNED' ? signedAt : null,
      },
    });
  }
}

/** B5: la revocación firmada marca el original como revocado (su PDF sellado no se toca). */
async function markOriginalRevoked(tx: AuditTx, tenantId: string, documentId: string, revokes: NonNullable<Revokes>, signedAt: Date, operatorId: string, verificationCode: string) {
  const revoked = await tx.document.updateMany({
    where: { id: revokes.documentId, tenantId, revokedAt: null },
    data: { revokedAt: signedAt, revokedByDocumentId: documentId },
  });
  if (revoked.count === 0) throw new AppError('El consentimiento de ese documento ya estaba revocado.', 409, 'ALREADY_REVOKED');
  await appendAuditEntry(tx, {
    tenantId,
    documentId: revokes.documentId,
    eventType: 'CONSENT_REVOKED',
    operatorId,
    description: `Consentimiento revocado por escrito (Ley 41/2002, art. 8.5) en el documento ${documentId} (CSV ${verificationCode}). El PDF firmado original no se modifica.`,
  });
}

/** Entradas de auditoría secundarias de la firma: negativa (B4), firma bajo el nivel exigido (A3) y TSA caída (L7). */
async function appendSecondaryAudit(
  tx: AuditTx, tenantId: string, documentId: string, operatorId: string,
  consent: ConsentDecision, evidenceDecision: EvidenceDecision, timestamp: string,
) {
  // B4: la negativa también es un evento propio (sin el motivo, que va en la hoja de evidencias)
  if (consent) {
    await appendAuditEntry(tx, { tenantId, documentId, eventType: 'CONSENT_REJECTED', operatorId, description: consentAuditText(consent) });
  }
  // A3: firma por debajo del nivel exigido, admitida con justificación
  if (evidenceDecision.override) {
    await appendAuditEntry(tx, {
      tenantId,
      documentId,
      eventType: 'EVIDENCE_LEVEL_OVERRIDE',
      operatorId,
      description: `Firma(s) ${evidenceDecision.override.fields.join(', ')} por debajo del nivel de evidencia exigido por la plantilla. Justificación: ${evidenceDecision.override.reason}`,
    });
  }
  // L7: con TSA_POLICY=fallback el PDF se selló sin sello de tiempo; queda constancia en la misma transacción
  if (timestamp === 'UNAVAILABLE') {
    await appendAuditEntry(tx, {
      tenantId,
      documentId,
      eventType: 'TSA_UNAVAILABLE',
      operatorId: 'SYSTEM',
      description: 'La TSA no respondió: el documento se selló sin sello de tiempo cualificado (TSA_POLICY=fallback). La fecha de la firma es la del servidor.',
    });
  }
}

export class SignatureService {
  /**
   * Procesa la firma de un documento: comprobaciones, evidencias, llamada al motor de PDFs (aplanado, sello,
   * biometría y evidencias), guardado del PDF firmado y confirmación en BD con su auditoría.
   * AUDITORIA fase 10b: cada paso es una función con nombre de este archivo.
   */
  /** Con el contexto del departamento que recibe (RLS, ADR-0011), se llame desde donde se llame. */
  static processSignature(...args: Parameters<typeof SignatureService.processSignatureUnscoped>): ReturnType<typeof SignatureService.processSignatureUnscoped> {
    return runAsTenant(args[1], () => SignatureService.processSignatureUnscoped(...args));
  }

  private static async processSignatureUnscoped(
    documentId: string,
    tenantId: string,
    elements: SignatureElement[],
    expectedVersion?: number,
    encryptedVector?: string,
    operatorId?: string,
    tabletId?: string,
    /** A3: motivo para firmar por debajo del nivel mínimo, si la plantilla lo permite */
    evidenceJustification?: unknown,
    /** F7: SHA-256 del texto informativo (RGPD art. 13) que la tablet mostró antes de firmar */
    privacyNoticeSha256?: unknown,
    /** B1: identificación de los firmantes distintos del profesional [{ role, name, idType, idNumber, method, relation }] */
    signers?: unknown,
    /** B3: informe de la tablet sobre cada traspaso (páginas leídas, voz alta, ampliación, horas) */
    handoff?: unknown,
    /** B4: { decision: 'REJECTED', role, reason } si el paciente o su representante deniega el consentimiento */
    consentDecision?: unknown,
    /** T-00.6: rol autenticado de quien firma (`req.currentUser.role`); de él sale el actor de la máquina de estados */
    actorRole?: string,
    /** T-07.3/T-07.4: hash del PDF que vio la tablet, hora declarada y desfase (parseClientContext) */
    clientContext: SignClientContext = EMPTY_CLIENT_CONTEXT
  ) {
    // T-00.6: el actor sale del rol de la sesión (un rol desconocido o ausente: 403)
    const actorKind = actorForRole(actorRole, operatorId ?? 'UNKNOWN').kind;

    // ── 1-2. Documento firmable y su PDF original ──
    const signable = await loadSignableDocument(documentId, tenantId, operatorId, tabletId, expectedVersion);
    // T-00.6: la clave no se llama `document` (el guardián marca cualquier desestructuración o acceso con ese nombre)
    const document = signable.signableDocument;
    // T-00.6: fallo rápido si ese actor no puede firmar (403), antes de llamar al motor; transition() lo repite
    resolveTransition(document.status, DocumentEvent.SIGN, actorKind);
    // Comprobados en loadSignableDocument: quien firma es quien reclamó, en la tablet que reclamó
    operatorId = signable.operatorId;
    tabletId = signable.tabletId;
    const pdfFullPath = await originalPdfPath(document);

    // ── 2.5. Vinculación del vector biométrico (A2) ──
    const originalSha256 = await fileSha256(pdfFullPath);
    // T-07.3: la tablet firmó otro PDF (el original se reemplazó, por ejemplo mientras estaba sin conexión)
    if (clientContext.documentSha256 && clientContext.documentSha256 !== originalSha256) {
      throw new AppError('El documento ha cambiado en el servidor desde que se abrió en la tablet: vuelva a abrirlo y firme de nuevo.', 409, 'DOCUMENT_CHANGED');
    }
    const imageHashes = signatureHashes(elements);
    const { bindingStatus, evidence, biometricKeyId } = await checkBiometricBinding(document, tenantId, encryptedVector, originalSha256, imageHashes);

    // ── 2.6. Nivel de evidencia y política de la plantilla (A3) ──
    // Antes de llamar al motor: una firma que no llega al mínimo no consume sellado ni TSA.
    const firmaFieldIds = elements.filter(el => el.tipo === 'firma').map(el => el.campoId);
    const evidenceDecision = evaluateEvidence(
      alignPolicies(parseFieldPolicies(jsonText(document.template?.schemaJson)), firmaFieldIds),
      firmaFieldIds.length,
      evidence,
      evidenceJustification
    );

    // ── 2.65. Firmantes e identificación (B1); B4: negativa del paciente o su representante ──
    const rejection = parseConsentDecision(consentDecision);
    const signerSlots = resolveSigners(
      deriveSlots(jsonText(document.template?.schemaJson)),
      firmaFieldIds,
      signers,
      operatorId,
      evidenceDecision.fields.map(f => f.level),
      { rejectingRole: rejection?.role }
    );
    const consent = rejection ? finalizeConsentDecision(rejection, signerSlots) : null;

    // ── 2.656. B5: si es una revocación, el original al que se refiere (y que no esté ya revocado) ──
    if (document.revokesDocumentId && consent) {
      throw new AppError('Un documento de revocación no se puede denegar: si el paciente no quiere revocar, cancele la revocación.', 422, 'CONSENT_DECISION_INVALID');
    }
    const revokes = document.revokesDocumentId ? await revocationEvidence(tenantId, document.revokesDocumentId) : null;

    // ── 2.655. Traspaso de la tablet a cada firmante (B3) y lectura obligatoria de la plantilla ──
    const handoffs = applyHandoffPolicy(parseHandoffs(handoff), signerSlots, document.template?.requireFullRead === true);

    // ── 2.66. Campos de la plantilla (B2): geometría de la plantilla, valores validados, fecha y nombres del servidor ──
    const professional = await prisma.user.findFirst({ where: { tenantId, operatorId }, select: { name: true } });
    const engineElements = composeEngineElements(jsonText(document.template?.schemaJson), elements, {
      now: new Date(),
      signers: signerSlots,
      professionalName: professional?.name ?? null,
      consentRejected: consent !== null,
    });

    // ── 2.68. Código Seguro de Verificación (A6): pie de cada página + QR, y consulta en /verificar ──
    const verificationCode = generateVerificationCode();
    const verification = { code: verificationCode, url: verificationUrl(verificationCode) };

    // ── 2.7. Registro de evidencias (A4): hoja final y evidence.json dentro del PDF sellado ──
    const evidenceRecord = await buildEvidenceRecord({
      documentId,
      tenantId,
      originPc: document.originPc,
      templateName: document.template?.name ?? null,
      originalSha256,
      operatorId,
      // C1: nombre y nº de serie del inventario si la tablet está registrada
      tabletId: await describeTablet(tenantId, tabletId),
      elements: engineElements,
      signatureSha256: imageHashes,
      decision: evidenceDecision,
      biometric: {
        status: bindingStatus,
        envelopeSha256: encryptedVector ? sha256Hex(encryptedVector) : null,
        keyId: biometricKeyId,
      },
      shownPrivacyNoticeSha256: privacyNoticeSha256,
      signers: signerSlots,
      handoffs,
      fullReadRequired: document.template?.requireFullRead === true,
      verification,
      consent,
      revokes,
      deviceClock: clientContext.deviceTime || clientContext.offline
        ? { declaredTime: clientContext.deviceTime, clockSkewMs: clientContext.clockSkewMs, offline: clientContext.offline }
        : undefined,
    });

    // ── 3-6. Sellado y confirmación. ADR-0010: si ninguna TSA responde, la firma no se pierde: el documento queda
    // pendiente de sello y SignatureService.retryPendingSeals lo completa; si la autovalidación falla, error de sellado.
    const job: SealJob = {
      documentId, tenantId, pdfFullPath, engineElements, encryptedVector, evidenceRecord, verification,
      signedAt: new Date().toISOString(),
      tabletId, operatorId, actorKind,
      lockOperator: document.lockedByOperatorId ?? 'UNKNOWN',
      lockedByTabletId: document.lockedByTabletId ?? null,
      bindingStatus, evidenceDecision, signerSlots, consent, revokes,
      // Map → pares: la orden se guarda como JSON mientras está pendiente
      handoffs: [...handoffs.entries()],
    };
    const claimGuard = {
      lockedByOperatorId: operatorId,
      lockedByTabletId: tabletId,
      // A2: el nonce comprobado sigue siendo el del reclamo (nadie liberó y volvió a reclamar entre medias)
      signNonceHash: document.signNonceHash,
      ...(expectedVersion !== undefined ? { version: expectedVersion } : {}),
    };

    let sealed: SignedPdf;
    try {
      sealed = await sealWithEngine(job);
    } catch (error: unknown) {
      const code = error instanceof AppError ? error.code : undefined;
      if (code === TSA_UNAVAILABLE_CODE || code === SEAL_VALIDATION_FAILED_CODE) {
        return deferSeal(job, document, claimGuard, code, (error as Error).message);
      }
      throw error;
    }
    return confirmSeal(job, sealed, document, DocumentEvent.SIGN, {
      kind: actorKind,
      operatorId: document.lockedByOperatorId ?? document.lockedByTabletId ?? 'UNKNOWN',
    }, claimGuard);
  }

  /**
   * T-03.2b (ADR-0010): reintenta los sellados pendientes que tocan. Retroceso exponencial de 1 min a 1 h; aviso a IT
   * (auditoría TSA_PENDING_ALERT, que va al SIEM) cuando uno lleva más de 30 min esperando a la TSA.
   */
  /** Trabajador de sellado pendiente: departamento a departamento (ADR-0011), con el contexto de cada uno; limit es por departamento. */
  static async retryPendingSeals(now: Date = new Date(), limit = 20): Promise<{ sealed: number; pending: number; failed: number }> {
    // `limit` es de toda la pasada (como antes de T-02.3), no de cada departamento: cada uno gasta del mismo presupuesto
    const total = { sealed: 0, pending: 0, failed: 0 };
    await forEachTenant('trabajador de sellado pendiente', async (t) => {
      const remaining = limit - (total.sealed + total.pending + total.failed);
      if (remaining <= 0) return;
      const counts = await SignatureService.retryPendingSealsForTenant(t.id, now, remaining);
      total.sealed += counts.sealed;
      total.pending += counts.pending;
      total.failed += counts.failed;
    });
    return total;
  }

  private static async retryPendingSealsForTenant(tenantId: string, now: Date, limit: number): Promise<{ sealed: number; pending: number; failed: number }> {
    const due = await prisma.pendingSeal.findMany({
      where: { tenantId, state: 'PENDING', nextAttemptAt: { lte: now } },
      orderBy: { nextAttemptAt: 'asc' },
      take: limit,
    });
    const counts = { sealed: 0, pending: 0, failed: 0 };
    for (const row of due) {
      const job = decodeSealJob(row.payload, row.tenantId, row.documentId);
      const doc = await prisma.document.findFirst({ where: { id: row.documentId, tenantId: row.tenantId } });
      if (!doc || doc.status !== DOCUMENT_STATUS.PENDING_TIMESTAMP) {
        await prisma.pendingSeal.delete({ where: { id: row.id } }).catch(() => {});
        continue;
      }
      try {
        const sealed = await sealWithEngine(job);
        await confirmSeal(job, sealed, doc, DocumentEvent.SEAL_COMPLETED, SYSTEM_CRON_ACTOR, {});
        counts.sealed++;
      } catch (error: unknown) {
        const code = error instanceof AppError ? error.code : undefined;
        const message = error instanceof Error ? error.message : String(error);
        if (code === SEAL_VALIDATION_FAILED_CODE) {
          await withAuditTransaction(row.tenantId, async (tx) => {
            await transition(tx, doc, DocumentEvent.SEAL_FAILED, SYSTEM_CRON_ACTOR, {
              data: {}, description: `Error de sellado: ${message} El documento no se entrega; IT puede reintentarlo.`,
            });
            await tx.pendingSeal.update({ where: { id: row.id }, data: { state: 'FAILED', lastError: message.slice(0, 500) } });
          });
          counts.failed++;
          continue;
        }
        // TSA caída, motor no disponible…: se vuelve a intentar más tarde
        const attempts = row.attempts + 1;
        const alert = !row.alertedAt && now.getTime() - row.createdAt.getTime() >= PENDING_ALERT_MS;
        await prisma.pendingSeal.update({
          where: { id: row.id },
          data: { attempts, nextAttemptAt: new Date(now.getTime() + retryDelayMs(attempts)), lastError: message.slice(0, 500), ...(alert ? { alertedAt: now } : {}) },
        });
        if (alert) {
          logger.error(`[Sellado] El documento ${row.documentId} lleva más de 30 minutos pendiente de sello de tiempo: revise las TSA (TSA_URLS).`);
          await withAuditTransaction(row.tenantId, async (tx) => {
            await appendAuditEntry(tx, {
              tenantId: row.tenantId, documentId: row.documentId, eventType: 'TSA_PENDING_ALERT', operatorId: 'SYSTEM_CRON',
              description: `El documento lleva más de 30 minutos firmado y pendiente de sello de tiempo: ninguna TSA responde (${attempts} intentos). Revise TSA_URLS y la conectividad.`,
            });
          });
        }
        counts.pending++;
      }
    }
    return counts;
  }

  /** ADR-0010: IT autoriza reintentar el sellado de un documento con error de sellado. */
  /** Con el contexto del departamento que recibe (RLS, ADR-0011), se llame desde donde se llame. */
  static retrySealError(...args: Parameters<typeof SignatureService.retrySealErrorUnscoped>): ReturnType<typeof SignatureService.retrySealErrorUnscoped> {
    return runAsTenant(args[1], () => SignatureService.retrySealErrorUnscoped(...args));
  }

  private static async retrySealErrorUnscoped(documentId: string, tenantId: string, operatorId: string) {
    const doc = await prisma.document.findFirst({ where: { id: documentId, tenantId } });
    if (!doc) throw new AppError('Documento no encontrado o no pertenece a su departamento.', 404);
    return withAuditTransaction(tenantId, async (tx) => {
      const moved = await transition(tx, doc, DocumentEvent.SEAL_RETRY, { kind: DocumentActorKind.IT, operatorId }, {
        data: {}, description: 'IT autoriza reintentar el sellado del documento.',
      });
      await tx.pendingSeal.update({ where: { documentId }, data: { state: 'PENDING', attempts: 0, nextAttemptAt: new Date(), alertedAt: null } });
      return moved;
    });
  }
}

// ── Sellado (pasos 3-6), compartido por la firma y los reintentos (ADR-0010) ──

/** Todo lo necesario para sellar y confirmar una firma ya tomada. Se guarda cifrado mientras está pendiente. */
interface SealJob {
  documentId: string;
  tenantId: string;
  pdfFullPath: string;
  engineElements: ReturnType<typeof composeEngineElements>;
  encryptedVector?: string;
  evidenceRecord: Awaited<ReturnType<typeof buildEvidenceRecord>>;
  verification: { code: string; url: string | null };
  signedAt: string;
  tabletId?: string;
  operatorId?: string;
  actorKind: DocumentActorKind;
  lockOperator: string;
  lockedByTabletId: string | null;
  bindingStatus: BiometricBindingStatus;
  evidenceDecision: EvidenceDecision;
  signerSlots: ResolvedSlot[];
  handoffs: Array<[HandoffMap extends Map<infer K, unknown> ? K : never, HandoffMap extends Map<unknown, infer V> ? V : never]>;
  consent: ConsentDecision;
  revokes: Revokes;
}

type HandoffMap = ReturnType<typeof applyHandoffPolicy>;

const PENDING_ALERT_MS = 30 * 60 * 1000;
/** 1, 2, 4, 8, 16, 32 minutos y después cada hora. */
export function retryDelayMs(attempts: number): number {
  return Math.min(60_000 * 2 ** Math.max(0, attempts - 1), 60 * 60_000);
}

const sealJobContext = (tenantId: string, documentId: string) => `pending-seal:${tenantId}:${documentId}`;

function encodeSealJob(job: SealJob): string {
  return encryptString(JSON.stringify(job), sealJobContext(job.tenantId, job.documentId));
}

function decodeSealJob(payload: string, tenantId: string, documentId: string): SealJob {
  return JSON.parse(decryptString(payload, sealJobContext(tenantId, documentId))) as SealJob;
}

function sealWithEngine(job: SealJob): Promise<SignedPdf> {
  return TsaService.flattenAndSignPdf(
    job.pdfFullPath, `${job.documentId}.pdf`, job.documentId, job.engineElements, job.tenantId,
    job.encryptedVector, job.evidenceRecord, job.verification,
  );
}

/** Guarda el PDF sellado y confirma en BD (transición, datos del documento y auditoría en la misma transacción). */
async function confirmSeal(
  job: SealJob, sealed: SignedPdf, document: DocumentRef & { lockedByTabletId?: string | null },
  event: typeof DocumentEvent.SIGN | typeof DocumentEvent.SEAL_COMPLETED, actor: DocumentActor, guard: TransitionWhere,
) {
  const { pdf: finalBufferToSave, timestamp, seal, padesLevel, archiveExpiresAt, validation } = sealed;
  const { documentId, tenantId, evidenceRecord, consent, revokes, evidenceDecision, signerSlots } = job;
  const verificationCode = job.verification.code;
  // A4: huella del PDF tal como queda guardado; va a la auditoría encadenada (ancla en ambos sentidos)
  const signedSha256 = sha256Hex(finalBufferToSave);
  const { signedRelPath, signedFullPath } = await writeSignedPdf(tenantId, documentId, finalBufferToSave);
  const signedAt = new Date(job.signedAt);

  let result;
  try {
    result = await withAuditTransaction(tenantId, async (tx) => {
      // T-00.6: transición SIGN (PROCESSING → COMPLETED) o SEAL_COMPLETED (PENDING_TIMESTAMP → COMPLETED) con
      // DOCUMENT_SIGNED en la misma transacción. La auditoría de la firma va antes de CONSENT_REVOKED del original (B5)
      const signed = await transition(tx, document, event, actor, {
        where: guard,
        data: {
          signedAt,
          signedPdfPath: signedRelPath,
          lockedByTabletId: null,
          lockedByOperatorId: null,
          lockedAt: null,
          signNonceHash: null, // un solo uso
          // A3/A4: registro de evidencias incrustado en el PDF + huella y estado del sello de tiempo
          // (jsonb, T-02.1d: se pasa por texto para que `undefined` se descarte como antes)
          evidenceJson: toJson(JSON.stringify({ ...evidenceRecord, signedPdfSha256: signedSha256, timestampStatus: timestamp })),
          // A6: lo que consulta /verificar (sobrevive a la purga RGPD: no son datos personales)
          verificationCode,
          signedPdfSha256: signedSha256,
          // T-03.4: el informe de la autovalidación del motor queda junto al certificado y el sello de tiempo
          sealJson: toJson(JSON.stringify({ certificate: seal ?? null, timestamp, validation: validation ?? null })),
          padesLevel: padesLevel ?? null,
          archiveExpiresAt: archiveExpiresAt ?? null,
          // ADR-0017: sin sello de tiempo (sin TSA configurada, o caída con 'fallback'): recibirá uno posterior
          lateTimestampPending: timestamp !== 'STAMPED',
          // B4: la negativa se sella igual que el consentimiento; aquí queda el sentido de la decisión
          consentDecision: consent ? consent.decision : null,
          version: { increment: 1 },
          ...(job.encryptedVector ? { encryptedVector: job.encryptedVector } : {}),
        },
        description: [
          event === DocumentEvent.SEAL_COMPLETED
            ? 'Documento firmado y sellado de forma inmutable tras esperar a la TSA (sellado pendiente completado).'
            : 'Documento firmado exitosamente y sellado de forma inmutable.',
          `Tableta: ${job.lockedByTabletId ?? 'desconocida'}.`,
          biometricAuditText(job.bindingStatus, job.encryptedVector),
          evidenceAuditText(evidenceDecision),
          signersAuditText(signerSlots),
          handoffAuditText(new Map(job.handoffs)),
          consentAuditText(consent),
          revokes ? `Revoca el consentimiento del documento ${revokes.documentId}${revokes.csv ? ` (CSV ${revokes.csv})` : ''}.` : '',
          `SHA-256 del PDF firmado: ${signedSha256}.`,
          `CSV: ${verificationCode}.`,
          ...(timestamp === 'UNAVAILABLE' ? [TSA_UNAVAILABLE_MARK] : []),
          ...(timestamp === 'DISABLED' ? [TSA_NOT_CONFIGURED_MARK] : []),
          ...(seal?.testCertificate ? [TEST_CERTIFICATE_MARK] : []),
        ].filter(Boolean).join(' '),
      });

      if (!signed) {
        throw conflictError();
      }

      if (revokes) await markOriginalRevoked(tx, tenantId, documentId, revokes, signedAt, job.lockOperator, verificationCode);
      await createSignatureSlots(tx, tenantId, documentId, signerSlots, job.tabletId, signedAt);
      if (event === DocumentEvent.SEAL_COMPLETED) await tx.pendingSeal.deleteMany({ where: { documentId } });

      const updatedDocument = await tx.document.findUniqueOrThrow({ where: { id: documentId } });
      const auditLog = signed.auditLog;

      await appendSecondaryAudit(tx, tenantId, documentId, job.lockOperator, consent, evidenceDecision, timestamp);

      return { updatedDocument, auditLog };
    });
  } catch (error: unknown) {
    // La BD no confirmó: eliminar el PDF huérfano recién escrito
    await fs.promises.unlink(signedFullPath).catch(() => {});
    throw error;
  }

  return { updatedDocument: result.updatedDocument, auditLog: result.auditLog, signedRelPath, pending: false as const };
}

/**
 * ADR-0010: la firma está tomada pero no se puede sellar ahora. TSA caída → PENDING_TIMESTAMP (se reintenta solo);
 * autovalidación fallida → SEAL_ERROR (espera a IT). La orden de sellado se guarda cifrada; la tablet queda libre.
 */
async function deferSeal(job: SealJob, document: DocumentRef, guard: TransitionWhere, code: string, message: string) {
  const tsaDown = code === TSA_UNAVAILABLE_CODE;
  const result = await withAuditTransaction(job.tenantId, async (tx) => {
    const moved = await transition(tx, document, tsaDown ? DocumentEvent.SEAL_PENDING : DocumentEvent.SEAL_FAILED,
      { kind: job.actorKind, operatorId: job.lockOperator }, {
        where: guard,
        data: { lockedByTabletId: null, lockedByOperatorId: null, lockedAt: null, signNonceHash: null, version: { increment: 1 } },
        description: tsaDown
          ? 'Documento firmado; ninguna TSA responde: queda pendiente de sello de tiempo y se completará automáticamente (ADR-0010).'
          : `Documento firmado, pero el PDF sellado no superó la autovalidación: ${message} No se entrega; IT puede reintentarlo.`,
      });
    if (!moved) throw conflictError();
    await tx.pendingSeal.create({
      data: {
        tenantId: job.tenantId,
        documentId: job.documentId,
        state: tsaDown ? 'PENDING' : 'FAILED',
        payload: encodeSealJob(job),
        nextAttemptAt: new Date(Date.now() + retryDelayMs(1)),
        lastError: message.slice(0, 500),
      },
    });
    const updatedDocument = await tx.document.findUniqueOrThrow({ where: { id: job.documentId } });
    return { updatedDocument, auditLog: moved.auditLog };
  });
  logger.warn(`[Sellado] Documento ${job.documentId} ${tsaDown ? 'pendiente de sello de tiempo (TSA caída)' : 'con error de sellado'}.`);
  return { updatedDocument: result.updatedDocument, auditLog: result.auditLog, signedRelPath: null, pending: true as const };
}
