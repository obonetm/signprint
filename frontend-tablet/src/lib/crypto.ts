// ============================================================================
// Criptografía Frontend (WebCrypto API)
// ============================================================================
// Cifra el vector biométrico (presión, inclinación, timing) de la firma antes de
// que abandone la memoria del navegador:
// 1. Se guarda cifrado en IndexedDB cuando el dispositivo está offline.
// 2. Viaja cifrado por la red.
// 3. Solo los custodios, reuniendo la clave privada fuera del servidor (tools/biometric-escrow), pueden
//    descifrarlo: el servidor solo tiene claves públicas (T-01.1).
//
// La clave pública la sirve el backend (GET /api/crypto/public-key). Se cachea en
// localStorage (es pública) para poder cifrar sin conexión.
// ============================================================================

import api from './api';
import { bindingAad, type BiometricBinding } from '../features/signatures/biometrics/binding';

const STORAGE_KEY = 'biometric_public_key';
/** Algoritmo del sobre v2 (ADR-0001, contrato biometric-envelope-v2). */
export const ENVELOPE_ALG = 'RSA-OAEP-256+A256GCM';
/**
 * Tamaño mínimo de la clave RSA con la que la tablet acepta cifrar. Las claves nuevas son de 4096 bits (ADR-0001,
 * el backend no importa menos); 3072 es el mínimo absoluto para seguir aceptando las claves anteriores y evitar que
 * una clave débil servida por error deje la biometría mal protegida.
 */
export const MIN_ACCEPTED_RSA_BITS = 3072;

interface PublicKeyInfo {
  keyId: string;
  pem: string;
}

let memoryKey: PublicKeyInfo | null = null;

function readCachedKey(): PublicKeyInfo | null {
  if (memoryKey) return memoryKey;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PublicKeyInfo;
    if (parsed?.keyId && parsed?.pem) {
      memoryKey = parsed;
      return parsed;
    }
  } catch {
    // caché corrupta: se vuelve a pedir al servidor
  }
  return null;
}

/** Descarga la clave pública vigente del servidor y la guarda en caché. */
export async function fetchPublicKey(): Promise<PublicKeyInfo> {
  const { data } = await api.get<PublicKeyInfo>('/api/crypto/public-key');
  if (!data?.keyId || !data?.pem) {
    throw new Error('Respuesta inválida al pedir la clave pública de cifrado.');
  }
  memoryKey = data;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // almacenamiento lleno o bloqueado: seguimos solo con la copia en memoria
  }
  return data;
}

/** Refresca la caché al iniciar sesión (no lanza: es oportunista). */
export async function prefetchPublicKey(): Promise<void> {
  try {
    await fetchPublicKey();
  } catch (err) {
    console.warn('[crypto] No se pudo precargar la clave pública:', err);
  }
}

async function getPublicKey(): Promise<PublicKeyInfo> {
  const cached = readCachedKey();
  if (cached) return cached;
  try {
    return await fetchPublicKey();
  } catch {
    throw new Error('No hay clave de cifrado disponible. Conecte la tablet a la red al menos una vez para poder firmar.');
  }
}

/** Convierte un PEM SPKI en CryptoKey usable por WebCrypto. */
async function importPublicKey(pem: string): Promise<CryptoKey> {
  const base64 = pem
    .replace(/-----BEGIN PUBLIC KEY-----/, '')
    .replace(/-----END PUBLIC KEY-----/, '')
    .replace(/\s/g, '');

  const binaryDerString = window.atob(base64);
  const binaryDer = new Uint8Array(binaryDerString.length);
  for (let i = 0; i < binaryDerString.length; i++) {
    binaryDer[i] = binaryDerString.charCodeAt(i);
  }

  const key = await window.crypto.subtle.importKey(
    'spki',
    binaryDer.buffer,
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['encrypt']
  );
  const bits = (key.algorithm as RsaHashedKeyAlgorithm).modulusLength;
  if (!(bits >= MIN_ACCEPTED_RSA_BITS)) {
    throw new Error(`La clave de cifrado biométrico es demasiado débil (${bits} bits). Avise a IT.`);
  }
  return key;
}

/**
 * Cifrado híbrido: AES-GCM para el payload y RSA-OAEP para la clave AES.
 * Sin binding: base64(JSON{ keyId, encryptedKey, iv, ciphertext }) (sobre v1).
 * Con binding (A2): base64(JSON{ v: 2, alg, keyId, encryptedKey, iv, ciphertext, binding }); el binding
 * va en claro para que el servidor lo compruebe sin descifrar, y es la AAD de AES-GCM, así que
 * el texto cifrado no se puede reutilizar con otro binding.
 */
export async function encryptBiometricData(data: unknown, binding?: BiometricBinding): Promise<string> {
  const { keyId, pem } = await getPublicKey();
  const publicKey = await importPublicKey(pem);

  const encodedData = new TextEncoder().encode(JSON.stringify(data));

  const aesKey = await window.crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt']
  );
  const iv = window.crypto.getRandomValues(new Uint8Array(12));

  const gcmParams: AesGcmParams = binding
    ? { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(bindingAad(binding)) }
    : { name: 'AES-GCM', iv };
  const encryptedPayload = await window.crypto.subtle.encrypt(gcmParams, aesKey, encodedData);
  const rawAesKey = await window.crypto.subtle.exportKey('raw', aesKey);
  const encryptedAesKey = await window.crypto.subtle.encrypt({ name: 'RSA-OAEP' }, publicKey, rawAesKey);

  const payload = {
    // `alg` no entra en la AAD (ADR-0001): un valor falso solo haría fallar el descifrado
    ...(binding ? { v: 2, alg: ENVELOPE_ALG } : {}),
    keyId,
    encryptedKey: arrayBufferToBase64(encryptedAesKey),
    iv: arrayBufferToBase64(iv.buffer),
    ciphertext: arrayBufferToBase64(encryptedPayload),
    ...(binding ? { binding } : {}),
  };

  return window.btoa(JSON.stringify(payload));
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}
