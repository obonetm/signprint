import fs from 'fs';
import { createDecipheriv, createHash, createPrivateKey, createPublicKey, privateDecrypt, constants as cryptoConstants, type KeyObject } from 'crypto';
import { config } from '../config-schema';
import { AppError } from '../errors';

/**
 * Cola de firmas sin conexión sellada para el servidor (ADR-0016, PD-07 · T-07.1).
 *
 * La tablet cifra cada firma pendiente con una clave AES-256-GCM nueva, envuelta con RSA-OAEP-256 con la clave PÚBLICA
 * de este servicio (mismo esquema que el sobre biométrico, `RSA-OAEP-256+A256GCM`). La tablet no puede descifrar su
 * propia cola. Solo el backend tiene la privada (Docker secret `offline_queue_key`, `OFFLINE_QUEUE_KEY_FILE`).
 *
 * Sobre (JSON): { v: 1, alg, keyId, signatureId, encryptedKey, iv, ciphertext } con binarios en base64url. La AAD de
 * AES-GCM liga el sobre al departamento, al documento y al id de la firma: un sobre no sirve para otro documento.
 * El contenido descifrado es { authToken, body }: el JWT del profesional que firmó y el cuerpo de POST …/sign.
 */

export const OFFLINE_ENVELOPE_ALG = 'RSA-OAEP-256+A256GCM';
export const OFFLINE_ENVELOPE_VERSION = 1;
const AAD_PREFIX = 'CLINICSIGN-OFFLINE-v1';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
/** Límite del sobre cifrado (las firmas llevan imágenes PNG en base64; el cuerpo JSON admite 14 MB, app.ts) */
const MAX_CIPHERTEXT_CHARS = 14 * 1024 * 1024;

export const offlineAad = (tenantId: string, documentId: string, signatureId: string) =>
  `${AAD_PREFIX}|${tenantId}|${documentId}|${signatureId}`;

interface LoadedKey { file: string; mtimeMs: number; privateKey: KeyObject; publicKeyPem: string; keyId: string }
let cached: LoadedKey | null = null;

/** Clave de la cola (se recarga si cambia el archivo). null si no está configurada o no se puede leer. */
function loadKey(): LoadedKey | null {
  const file = config.offlineQueueKeyFile;
  if (!file) return null;
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
  if (cached && cached.file === file && cached.mtimeMs === mtimeMs) return cached;
  const privateKey = createPrivateKey(fs.readFileSync(file, 'utf8'));
  if (privateKey.asymmetricKeyType !== 'rsa' || (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 3072) {
    throw new Error('OFFLINE_QUEUE_KEY_FILE debe ser una clave RSA de al menos 3072 bits.');
  }
  const publicKey = createPublicKey(privateKey);
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  cached = {
    file, mtimeMs, privateKey,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    keyId: createHash('sha256').update(spki).digest('hex'),
  };
  return cached;
}

export interface OfflineQueuePublicKey { keyId: string; alg: string; publicKeyPem: string }

/** Clave pública que la tablet usa para sellar su cola, o null si la firma sin conexión no está configurada. */
export function offlineQueuePublicKey(): OfflineQueuePublicKey | null {
  const key = loadKey();
  return key ? { keyId: key.keyId, alg: OFFLINE_ENVELOPE_ALG, publicKeyPem: key.publicKeyPem } : null;
}

export interface UnsealedSignature {
  signatureId: string;
  authToken: string;
  body: Record<string, unknown>;
}

const invalid = (detail: string) => new AppError(`Sobre de firma sin conexión no válido: ${detail}.`, 400, 'OFFLINE_ENVELOPE_INVALID');
const b64 = (value: unknown, name: string, max = 64 * 1024): Buffer => {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || !B64URL_RE.test(value)) throw invalid(name);
  return Buffer.from(value, 'base64url');
};

/**
 * Abre un sobre de la cola para `tenantId` y `documentId`. 503 si no hay clave configurada, 409 si se selló con otra
 * clave, 400 si el sobre está mal formado, alterado o es de otro documento.
 */
export function unsealOfflineSignature(envelope: unknown, tenantId: string, documentId: string): UnsealedSignature {
  const key = loadKey();
  if (!key) throw new AppError('La firma sin conexión no está configurada en el servidor.', 503, 'OFFLINE_QUEUE_NOT_CONFIGURED');
  if (!envelope || typeof envelope !== 'object') throw invalid('formato');
  const e = envelope as Record<string, unknown>;
  if (e.v !== OFFLINE_ENVELOPE_VERSION || e.alg !== OFFLINE_ENVELOPE_ALG) throw invalid('versión o algoritmo');
  if (typeof e.signatureId !== 'string' || !UUID_RE.test(e.signatureId)) throw invalid('id de firma');
  if (e.keyId !== key.keyId) {
    throw new AppError('La firma se selló con una clave del servidor que ya no está en uso.', 409, 'OFFLINE_KEY_UNKNOWN');
  }
  const encryptedKey = b64(e.encryptedKey, 'clave');
  const iv = b64(e.iv, 'iv');
  const sealed = b64(e.ciphertext, 'contenido', MAX_CIPHERTEXT_CHARS);
  if (iv.length !== 12 || sealed.length <= 16) throw invalid('longitudes');

  let plaintext: Buffer;
  try {
    const aesKey = privateDecrypt({ key: key.privateKey, padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, encryptedKey);
    if (aesKey.length !== 32) throw new Error('clave AES');
    // WebCrypto añade la etiqueta de autenticación (16 bytes) al final del texto cifrado
    const decipher = createDecipheriv('aes-256-gcm', aesKey, iv);
    decipher.setAAD(Buffer.from(offlineAad(tenantId, documentId, e.signatureId), 'utf8'));
    decipher.setAuthTag(sealed.subarray(sealed.length - 16));
    plaintext = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
  } catch {
    // No se distingue el motivo (clave, etiqueta o AAD de otro documento): no da pistas a quien manipula el sobre
    throw invalid('no se puede abrir');
  }

  let content: unknown;
  try {
    content = JSON.parse(plaintext.toString('utf8'));
  } catch {
    throw invalid('contenido');
  }
  const c = content as Record<string, unknown> | null;
  if (!c || typeof c.authToken !== 'string' || !c.body || typeof c.body !== 'object' || Array.isArray(c.body)) throw invalid('contenido');
  return { signatureId: e.signatureId.toLowerCase(), authToken: c.authToken, body: c.body as Record<string, unknown> };
}
