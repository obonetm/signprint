// ============================================================================
// Vinculación del vector biométrico con el documento (plan de evolución, A2/A3)
// ============================================================================
// Réplica exacta de backend/src/services/biometric-binding.ts: la forma canónica
// (bindingAad) es la AAD de AES-GCM y el servidor la reconstruye para comprobarla.
// Si cambia aquí, cambiarla también allí.
// ============================================================================

import { evidenceLine, type EvidenceSummary } from './evidence';

export const BINDING_PREFIX = 'CLINICSIGN-BIO-v2';

export interface BiometricBinding {
  documentId: string;
  /** SHA-256 (hex) del PDF original descargado. */
  documentSha256: string;
  /** Nonce de un solo uso que el servidor entregó al reclamar el documento. */
  nonce: string;
  /** SHA-256 (hex) de cada imagen de firma enviada (en el orden de los elementos). */
  signatureSha256: string[];
  /** A3: resumen de la captura de cada firma (mismo orden). El servidor calcula el nivel con él. */
  evidence: EvidenceSummary[];
}

export function bindingAad(b: BiometricBinding): string {
  return [
    BINDING_PREFIX,
    b.documentId,
    b.documentSha256,
    b.nonce,
    b.signatureSha256.join(','),
    b.evidence.map(evidenceLine).join(';'),
  ].join('\n');
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(data: string | ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data);
  return toHex(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
}

export async function blobSha256(blob: Blob): Promise<string> {
  return sha256Hex(await blob.arrayBuffer());
}

/** Hash de cada imagen de firma, en el mismo orden que el servidor (solo elementos `firma`). */
export async function signatureHashes(elements: Array<{ tipo: string; valor?: unknown }>): Promise<string[]> {
  return Promise.all(elements.filter(el => el.tipo === 'firma').map(el => sha256Hex(String(el.valor))));
}
