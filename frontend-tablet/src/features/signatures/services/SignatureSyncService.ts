import axios from 'axios';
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
import { sessionStore } from '../../../lib/session';
import { offlineQueueLimits, offlineSignBlockReason, sealForServer } from '../../../lib/offline-queue';
import { serverClockState } from '../../../lib/server-clock';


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

/** Resultado del envío: `sent` si el servidor la aceptó; `queued` si quedó guardada en la tablet para enviarla después. */
/**
 * sent: firmado y sellado · queued: sin servidor, guardado en la tablet · sealPending: el servidor recibió la firma pero
 * el sellado queda pendiente (TSA caída) o lo revisará IT (ADR-0010, T-03.2c); la firma no se pierde
 */
export type SubmitOutcome = 'sent' | 'queued' | 'sealPending';

/**
 * ¿Merece la pena guardar la firma y reintentarla? Sí si no hubo respuesta (sin red, servidor caído, tiempo
 * agotado) o el servidor dijo que lo intentemos más tarde (502/503/504: motor o TSA no disponibles). No si
 * rechazó la firma (4xx): reintentarla no lo arregla y el profesional debe verlo ahora.
 */
export function isRetryableSubmitError(err: unknown): boolean {
  if (!axios.isAxiosError(err)) return false;
  if (!err.response) return true;
  return [502, 503, 504].includes(err.response.status);
}

/**
 * Pide al service worker que envíe las firmas pendientes (ROB-7). Con Background Sync (Chrome) lo hace también
 * el navegador; sin él (Safari/iPadOS, Firefox) solo así se envían. Sin service worker (desarrollo) no hace nada.
 */
export async function requestSignatureSync(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration().catch(() => undefined);
  if (!registration) return;
  if ('SyncManager' in window) {
    await (registration as ServiceWorkerRegistrationWithSync).sync.register('sync-signatures').catch((err: unknown) => {
      console.warn('[SignatureSyncService] Background Sync no disponible:', err);
    });
  }
  (registration.active ?? navigator.serviceWorker.controller)?.postMessage({ type: 'SYNC_SIGNATURES' });
}

/**
 * ADR-0016: firmas guardadas por una versión anterior (cuerpo y JWT en claro). Se sellan en cuanto la tablet tiene la
 * clave de la cola y se borra la copia en claro. Si no se puede (sin clave aún), se quedan como estaban y el service
 * worker las sigue enviando por la ruta antigua. No lanza.
 */
export async function sealLegacyPending(): Promise<number> {
  let sealedCount = 0;
  const legacy = await db.pendingMutations.filter(m => !m.sealed && !!m.payload && !!m.authToken && !!m.tenantId).toArray().catch(() => []);
  for (const m of legacy) {
    try {
      const envelope = await sealForServer(m.tenantId!, m.documentId, m.authToken!, JSON.parse(m.payload) as unknown);
      // undefined borra el campo en Dexie: no queda el JWT ni el operador en claro
      await db.pendingMutations.update(m.localId!, { sealed: JSON.stringify(envelope), payload: '', authToken: undefined, operatorId: undefined });
      sealedCount++;
    } catch (err) {
      console.warn('[SignatureSyncService] No se pudo sellar una firma antigua; se enviará por la ruta anterior.', err);
      break; // sin clave: las demás fallarían igual
    }
  }
  return sealedCount;
}

/**
 * T-07.2: firmas guardadas hace más de la ventana sin conexión (OFFLINE_SIGNATURE_MAX_HOURS). El servidor ya no las
 * aceptaría: pasan a conflictos (solo documento, fecha y motivo; sin el sobre) para que el profesional lo vea. No lanza.
 */
export async function expireStaleQueue(now: number = Date.now()): Promise<number> {
  const maxAgeMs = offlineQueueLimits().maxHours * 3600_000;
  try {
    return await db.transaction('rw', db.pendingMutations, db.conflictMutations, async () => {
      const stale = await db.pendingMutations.filter(m => now - Date.parse(m.createdAt) > maxAgeMs).toArray();
      for (const m of stale) {
        await db.conflictMutations.add({
          documentId: m.documentId, type: m.type, payload: '', createdAt: m.createdAt, retries: m.retries, tenantId: m.tenantId,
          error: `La firma se guardó sin conexión hace más de ${maxAgeMs / 3600_000} h y ya no se puede enviar: vuelva a firmar el documento.`,
          conflictAt: new Date(now).toISOString(),
        });
        await db.pendingMutations.delete(m.localId!);
      }
      return stale.length;
    });
  } catch (err) {
    console.warn('[SignatureSyncService] No se pudo revisar la caducidad de la cola.', err);
    return 0;
  }
}

export class SignatureSyncService {
  /**
   * Procesa la firma y la envía al servidor o, si no está disponible, la guarda en IndexedDB para enviarla después.
   * Centraliza toda la lógica criptográfica y de persistencia.
   *
   * @param documentId ID del documento
   * @param payload Datos extraídos del canvas y la plantilla
   * @throws Error si falla el cifrado, el guardado local o el servidor rechaza la firma
   */
  static async submitSignature(documentId: string, payload: SignaturePayload): Promise<SubmitOutcome> {
    const { elements, version, evidenceJustification, privacyNoticeSha256, signers, handoff, consentDecision } = payload;
    // Ciframos siempre en la tablet (también online: defensa en profundidad antes de la terminación TLS)
    const encryptedVector = await encryptRecord(documentId, payload);
    // T-07.3/T-07.4: hash del PDF que se mostró (el servidor rechaza si el original cambió), hora declarada y desfase medido
    const clock = serverClockState();
    const body = {
      elements, version, encryptedVector, evidenceJustification, privacyNoticeSha256, signers, handoff, consentDecision,
      documentSha256: payload.bindingContext?.documentSha256, deviceTime: new Date().toISOString(), clockSkewMs: clock?.skewMs,
    };

    if (navigator.onLine) {
      try {
        const res = await api.post(`${API_BASE}/api/documents/${documentId}/sign`, body, { timeout: 15_000 });
        return res.status === 202 && res.data?.pending ? 'sealPending' : 'sent';
      } catch (err: unknown) {
        // ROB-7: antes solo se guardaba si el navegador se creía sin red; con wifi pero sin servidor la firma se perdía
        if (!isRetryableSubmitError(err)) throw err;
        console.warn('[SignatureSyncService] El servidor no está disponible: la firma se guarda para enviarla después.', err);
      }
    }

    // ADR-0016: se guarda SELLADA para el servidor (firma y JWT dentro del sobre); nunca en claro. Si la tablet no
    // tiene aún la clave de la cola, sealForServer lanza y la firma no se guarda (el profesional lo ve ahora)
    const tenantId = sessionStore.get('current_tenant_id');
    const authToken = sessionStore.get('auth_token');
    if (!tenantId || !authToken) throw new Error('La sesión no es válida: vuelva a iniciar sesión para firmar.');
    // T-07.2/T-07.4: cola llena, reloj desajustado o demasiado tiempo sin servidor → no se guarda (se avisa ahora)
    const blocked = offlineSignBlockReason(await db.pendingMutations.count(), clock);
    if (blocked) throw new Error(blocked);
    const envelope = await sealForServer(tenantId, documentId, authToken, body);
    await db.pendingMutations.add({
      documentId,
      type: 'SIGN',
      payload: '',
      sealed: JSON.stringify(envelope),
      createdAt: new Date().toISOString(),
      retries: 0,
      tenantId,
      // El service worker lo necesita en la cabecera (no puede leer localStorage); ya está en localStorage en claro
      deviceToken: sessionStore.get('device_token') ?? undefined,
    });
    await requestSignatureSync();
    return 'queued';
  }
}
