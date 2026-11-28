import crypto from 'crypto';
import fs from 'fs';
import { AppError } from '../errors';
import { evidenceLine, parseEvidenceSummary, type EvidenceSummary } from './evidence-level';

/**
 * Vinculación del vector biométrico con el documento (plan de evolución, tarea A2).
 *
 * El sobre v2 lleva en claro un objeto `binding` y lo usa como AAD de AES-GCM:
 *  - el servidor comprueba el `binding` SIN descifrar (documento, hash del PDF original,
 *    nonce de un solo uso emitido al reclamar, hash de cada imagen de firma);
 *  - quien descifre el vector (custodio, tarea A5) comprueba criptográficamente que el
 *    texto cifrado pertenece a ese binding: un vector trasplantado a otro documento no descifra.
 *
 * Réplica exacta en frontend-tablet/src/features/signatures/biometrics/binding.ts:
 * si cambia la forma canónica aquí, cambiarla también allí (lo comprueban los tests de ambos lados).
 */

export const BINDING_PREFIX = 'CLINICSIGN-BIO-v2';

export interface BiometricBinding {
  documentId: string;
  /** SHA-256 (hex) del PDF original tal como lo descargó la tablet. */
  documentSha256: string;
  /** Nonce de un solo uso entregado en el reclamo (base64url, 32 bytes). */
  nonce: string;
  /** SHA-256 (hex) de cada imagen de firma (`valor` de los elementos `firma`, en orden). */
  signatureSha256: string[];
  /** A3: resumen de la captura de cada firma (mismo orden): base del nivel de evidencia. */
  evidence: EvidenceSummary[];
}

const HEX64 = /^[0-9a-f]{64}$/;
const NONCE = /^[A-Za-z0-9_-]{43}$/;
const MAX_SIGNATURE_FIELDS = 50;

/** Forma canónica del binding: es la AAD de AES-GCM. Una línea por campo, sin JSON (sin ambigüedad de orden). */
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

export function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/** Nonce de firma: el valor va a la tablet; en la BD solo su hash. */
export function newSignNonce(): { nonce: string; hash: string } {
  const nonce = crypto.randomBytes(32).toString('base64url');
  return { nonce, hash: hashNonce(nonce) };
}

export function hashNonce(nonce: string): string {
  return sha256Hex(`sign-nonce:${nonce}`);
}

/** Hash de cada imagen de firma, en el orden en que llegan los elementos. */
export function signatureHashes(elements: Array<{ tipo: string; valor?: unknown }>): string[] {
  return elements.filter(el => el.tipo === 'firma').map(el => sha256Hex(String(el.valor)));
}

export async function fileSha256(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** Valida la forma del binding (sin contexto). Lanza 400 si no es válido. */
export function parseBinding(value: unknown): BiometricBinding {
  const bad = () => new AppError('El vector biométrico tiene una vinculación inválida.', 400, 'INVALID_BIOMETRIC_BINDING');
  if (!value || typeof value !== 'object') throw bad();
  const b = value as Record<string, unknown>;
  const { documentId, documentSha256, nonce, signatureSha256, evidence } = b;
  if (typeof documentId !== 'string' || documentId.length === 0 || documentId.length > 100 || documentId.includes('\n')) throw bad();
  if (typeof documentSha256 !== 'string' || !HEX64.test(documentSha256)) throw bad();
  if (typeof nonce !== 'string' || !NONCE.test(nonce)) throw bad();
  if (!Array.isArray(signatureSha256) || signatureSha256.length === 0 || signatureSha256.length > MAX_SIGNATURE_FIELDS
    || !signatureSha256.every(h => typeof h === 'string' && HEX64.test(h))) throw bad();
  // A3: un resumen de captura por cada imagen de firma
  if (!Array.isArray(evidence) || evidence.length !== signatureSha256.length) throw bad();
  return { documentId, documentSha256, nonce, signatureSha256: signatureSha256 as string[], evidence: evidence.map(parseEvidenceSummary) };
}

export interface BindingExpectation {
  documentId: string;
  documentSha256: string;
  /** Hash del nonce guardado al reclamar (null en documentos reclamados antes de A2). */
  nonceHash: string | null;
  signatureSha256: string[];
}

/**
 * Comprueba el binding contra el estado real del servidor. Errores:
 *  - 409 SIGN_SESSION_MISMATCH: el nonce no es el de este reclamo (liberado y vuelto a reclamar, o reutilizado)
 *  - 422 DOCUMENT_HASH_MISMATCH: la tablet firmó otro PDF
 *  - 422 BIOMETRIC_BINDING_MISMATCH: otro documento o imágenes de firma distintas de las enviadas
 */
export function assertBindingMatches(binding: BiometricBinding, expected: BindingExpectation): void {
  if (binding.documentId !== expected.documentId) {
    throw new AppError('El vector biométrico pertenece a otro documento.', 422, 'BIOMETRIC_BINDING_MISMATCH');
  }
  if (expected.nonceHash !== null && hashNonce(binding.nonce) !== expected.nonceHash) {
    throw new AppError('La sesión de firma ya no es válida (el documento se liberó o se volvió a abrir). Abra el documento de nuevo y vuelva a firmar.', 409, 'SIGN_SESSION_MISMATCH');
  }
  if (binding.documentSha256 !== expected.documentSha256) {
    throw new AppError('El documento firmado en la tablet no coincide con el original del servidor.', 422, 'DOCUMENT_HASH_MISMATCH');
  }
  const same = binding.signatureSha256.length === expected.signatureSha256.length
    && binding.signatureSha256.every((h, i) => h === expected.signatureSha256[i]);
  if (!same) {
    throw new AppError('El vector biométrico no corresponde a las firmas enviadas.', 422, 'BIOMETRIC_BINDING_MISMATCH');
  }
}
