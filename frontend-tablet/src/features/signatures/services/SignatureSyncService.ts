import api, { API_BASE } from '../../../lib/api';
import { db } from '../../../lib/db';
import { encryptBiometricData } from '../../../lib/crypto';
import type { BiometricRecord } from '../biometrics/capture';
import { signatureHashes, type BiometricBinding } from '../biometrics/binding';
import { summarizeEvidence } from '../biometrics/evidence';
import type { toSignerPayload } from '../signers';
import type { toHandoffPayload } from '../handoff';
import type { toConsentPayload } from '../consent';
import type { ServiceWorkerRegistrationWithSync, SignatureElement } from '../../../types';


/** Datos para vincular el vector al documento (A2): el nonce del reclamo y el hash del PDF descargado. */
export interface BindingContext {
  nonce: string;
  documentSha256: string;
}

export interface SignaturePayload {
  elements: SignatureElement[];
  version: number;
  /** Registro biométrico de todos los campos de firma (null si no hay trazos). Se cifra antes de salir. */
  biometric: BiometricRecord | null;
  /**
   * Sin contexto (documento reclamado antes de A2 o PDF aún sin hash) se envía un sobre v1;
   * el servidor solo lo acepta si el reclamo no tiene nonce.
   */
  bindingContext: BindingContext | null;
  /** A3: justificación para firmar por debajo del nivel mínimo (solo si la plantilla lo permite). */
  evidenceJustification?: string;
  /** F7: SHA-256 del texto informativo (RGPD art. 13) mostrado en el editor. */
  privacyNoticeSha256?: string;
  /** B1: identificación de los firmantes distintos del profesional. */
  signers?: Array<ReturnType<typeof toSignerPayload>>;
  /** B3: cómo fue el turno de cada firmante con la tablet bloqueada. */
  handoff?: ReturnType<typeof toHandoffPayload>;
  /** B4: negativa del paciente o su representante. */
  consentDecision?: ReturnType<typeof toConsentPayload>;
}

/** Cifra el registro, vinculado al documento si hay contexto. El binding también va dentro del registro. */
async function encryptRecord(documentId: string, payload: SignaturePayload): Promise<string | undefined> {
  const { biometric, bindingContext, elements } = payload;
  if (!biometric) return undefined;
  if (!bindingContext) return encryptBiometricData(biometric);

  const signatureSha256 = await signatureHashes(elements);
  // A3: un resumen por imagen de firma, en el mismo orden (useDocumentEditor captura en ese orden)
  if (biometric.fields.length !== signatureSha256.length) {
    throw new Error('No se capturaron los datos biométricos de todas las firmas. Borre las firmas y vuelva a firmar.');
  }
  const binding: BiometricBinding = {
    documentId,
    documentSha256: bindingContext.documentSha256,
    nonce: bindingContext.nonce,
    signatureSha256,
    evidence: biometric.fields.map(f => summarizeEvidence(f)),
  };
  return encryptBiometricData({ ...biometric, binding }, binding);
}

export class SignatureSyncService {
  /**
   * Procesa la firma y decide si enviarla por red o guardarla en IndexedDB para Background Sync.
   * Centraliza toda la lógica criptográfica y de persistencia.
   *
   * @param documentId ID del documento
   * @param payload Datos extraídos del canvas y la plantilla
   * @throws Error si falla el cifrado o el guardado local/remoto
   */
  static async submitSignature(documentId: string, payload: SignaturePayload): Promise<void> {
    const { elements, version, evidenceJustification, privacyNoticeSha256, signers, handoff, consentDecision } = payload;
    // Ciframos siempre en la tablet (también online: defensa en profundidad antes de la terminación TLS)
    const encryptedVector = await encryptRecord(documentId, payload);

    // 1. Manejo de estado Offline
    if (!navigator.onLine) {
      const payloadString = JSON.stringify({
        elements,
        version,
        encryptedVector,
        evidenceJustification,
        privacyNoticeSha256,
        signers,
        handoff,
        consentDecision,
      });

      // Guardar en la cola (IndexedDB)
      await db.pendingMutations.add({
        documentId,
        type: 'SIGN',
        payload: payloadString,
        createdAt: new Date().toISOString(),
        retries: 0,
        tenantId: localStorage.getItem('current_tenant_id') ?? undefined,
        operatorId: localStorage.getItem('current_operator_id') ?? undefined,
        authToken: localStorage.getItem('auth_token') ?? undefined,
        deviceToken: localStorage.getItem('device_token') ?? undefined,
      });

      // Intentar registrar el evento Background Sync
      if ('serviceWorker' in navigator && 'SyncManager' in window) {
        try {
          const sw = await navigator.serviceWorker.ready;
          await (sw as ServiceWorkerRegistrationWithSync).sync.register('sync-signatures');
        } catch (err) {
          console.warn('[SignatureSyncService] Background sync API no disponible o falló:', err);
        }
      }
      return;
    }

    // 2. Flujo Online Normal
    await api.post(
      `${API_BASE}/api/documents/${documentId}/sign`,
      {
        elements,
        version,
        encryptedVector,
        evidenceJustification,
        privacyNoticeSha256,
        signers,
        handoff,
        consentDecision,
      },
      { timeout: 15_000 }
    );
  }
}
