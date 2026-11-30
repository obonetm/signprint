// ============================================================================
// Cola de firmas sin conexión sellada para el servidor (ADR-0016, PD-07 · T-07.1)
// ============================================================================
// Cada firma que no se puede enviar se cifra aquí con una clave AES-256-GCM nueva, envuelta con RSA-OAEP-256 con la
// clave PÚBLICA de la cola del servidor (GET /api/documents/offline-key). La tablet NO puede descifrar su propia cola:
// en IndexedDB no hay ninguna clave que la abra. Dentro del sobre van la firma completa y el JWT del profesional; en
// claro solo queda lo necesario para gestionar la cola (documento, departamento, fecha, reintentos).
//
// La AAD liga el sobre al departamento, al documento y al id de la firma (igual que el backend,
// services/offline-queue.service.ts): un sobre no sirve para otro documento ni se acepta dos veces.
// ============================================================================

import api from './api';
import { MIN_ACCEPTED_RSA_BITS } from './crypto';
import type { ServerClockState } from './server-clock';

const STORAGE_KEY = 'offline_queue_key';
export const OFFLINE_ENVELOPE_ALG = 'RSA-OAEP-256+A256GCM';
export const OFFLINE_ENVELOPE_VERSION = 1;

/** T-07.2/T-07.4: límites de la cola que fija el servidor (GET /api/documents/offline-key). */
export interface OfflineQueueLimits {
  maxSignatures: number;
  maxHours: number;
  maxClockSkewMs: number;
}

/** Si el servidor no los envía (versión anterior), los mismos valores por defecto que el backend. */
export const DEFAULT_OFFLINE_LIMITS: OfflineQueueLimits = { maxSignatures: 20, maxHours: 12, maxClockSkewMs: 5 * 60_000 };

export interface OfflineQueueKey {
  keyId: string;
  alg: string;
  publicKeyPem: string;
  limits?: OfflineQueueLimits;
}

const positive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

/** Límites guardados con la clave (o los de por defecto). */
export function offlineQueueLimits(key: OfflineQueueKey | null = cachedOfflineQueueKey()): OfflineQueueLimits {
  const l = key?.limits;
  return {
    maxSignatures: positive(l?.maxSignatures) ? l.maxSignatures : DEFAULT_OFFLINE_LIMITS.maxSignatures,
    maxHours: positive(l?.maxHours) ? l.maxHours : DEFAULT_OFFLINE_LIMITS.maxHours,
    maxClockSkewMs: positive(l?.maxClockSkewMs) ? l.maxClockSkewMs : DEFAULT_OFFLINE_LIMITS.maxClockSkewMs,
  };
}

/**
 * T-07.2/T-07.4: motivo por el que la tablet NO debe guardar ahora una firma sin conexión, o null si puede.
 * La comprobación definitiva la hace el servidor al recibirla; esto evita que el profesional firme algo que se rechazará.
 */
export function offlineSignBlockReason(pendingCount: number, clock: ServerClockState | null, now: number = Date.now()): string | null {
  const key = cachedOfflineQueueKey();
  if (!key) return 'La firma sin conexión no está preparada en esta tablet: conéctela a la red e inicie sesión una vez para activarla.';
  const limits = offlineQueueLimits(key);
  if (!clock) return 'La tablet no ha podido comprobar su hora con el servidor: conéctela a la red antes de firmar sin conexión.';
  if (Math.abs(clock.skewMs) > limits.maxClockSkewMs) {
    const minutes = Math.round(Math.abs(clock.skewMs) / 60_000);
    return `El reloj de la tablet difiere ${minutes} min del servidor: la firma sin conexión está desactivada. Avise a IT para corregir la hora.`;
  }
  if (now - clock.lastContactAt > limits.maxHours * 3600_000) {
    return `La tablet lleva más de ${limits.maxHours} h sin conectar con el servidor: conéctela a la red para seguir firmando.`;
  }
  if (pendingCount >= limits.maxSignatures) {
    return `Ya hay ${pendingCount} firmas guardadas sin conexión (máximo ${limits.maxSignatures}): conecte la tablet a la red para enviarlas antes de firmar más.`;
  }
  return null;
}

export interface SealedEnvelope {
  v: 1;
  alg: string;
  keyId: string;
  signatureId: string;
  encryptedKey: string;
  iv: string;
  ciphertext: string;
}

export const offlineAad = (tenantId: string, documentId: string, signatureId: string) =>
  `CLINICSIGN-OFFLINE-v1|${tenantId}|${documentId}|${signatureId}`;

function isKey(value: unknown): value is OfflineQueueKey {
  const v = value as Partial<OfflineQueueKey> | null;
  return !!v && typeof v.keyId === 'string' && /^[0-9a-f]{64}$/.test(v.keyId) && v.alg === OFFLINE_ENVELOPE_ALG
    && typeof v.publicKeyPem === 'string' && v.publicKeyPem.includes('BEGIN PUBLIC KEY');
}

/** Clave pública guardada (es pública: localStorage), o null si la tablet aún no la tiene. */
export function cachedOfflineQueueKey(): OfflineQueueKey | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return isKey(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Pide la clave pública de la cola al servidor y la guarda (con sesión de profesional y la tablet emparejada).
 * Oportunista: sin red o sin firma sin conexión configurada (503) se conserva la que hubiera.
 */
export async function refreshOfflineQueueKey(): Promise<void> {
  try {
    const { data } = await api.get<unknown>('/api/documents/offline-key');
    if (isKey(data)) localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // sin red, sin sesión o no configurada: la firma sin conexión usará la clave guardada (si la hay)
  }
}

function pemToDer(pem: string): ArrayBuffer {
  const base64 = pem.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, '').replace(/\s/g, '');
  const binary = atob(base64);
  const der = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) der[i] = binary.charCodeAt(i);
  return der.buffer;
}

function base64url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Sella una firma para el servidor. Lanza si la tablet no tiene la clave de la cola (nunca se conectó con esta
 * versión) o si la clave es débil: en ese caso la firma NO se guarda en claro.
 */
export async function sealForServer(tenantId: string, documentId: string, authToken: string, body: unknown): Promise<SealedEnvelope> {
  const key = cachedOfflineQueueKey();
  if (!key) {
    throw new Error('La firma sin conexión no está preparada en esta tablet: conéctela a la red e inicie sesión una vez para activarla.');
  }
  const publicKey = await crypto.subtle.importKey('spki', pemToDer(key.publicKeyPem), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const bits = (publicKey.algorithm as RsaHashedKeyAlgorithm).modulusLength;
  if (!(bits >= MIN_ACCEPTED_RSA_BITS)) throw new Error(`La clave de la cola sin conexión es demasiado débil (${bits} bits). Avise a IT.`);

  const signatureId = crypto.randomUUID();
  const aesKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const additionalData = new TextEncoder().encode(offlineAad(tenantId, documentId, signatureId));
  const plaintext = new TextEncoder().encode(JSON.stringify({ authToken, body }));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, aesKey, plaintext);
  const encryptedKey = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, publicKey, await crypto.subtle.exportKey('raw', aesKey));

  return {
    v: OFFLINE_ENVELOPE_VERSION, alg: OFFLINE_ENVELOPE_ALG, keyId: key.keyId, signatureId,
    encryptedKey: base64url(encryptedKey), iv: base64url(iv.buffer), ciphertext: base64url(ciphertext),
  };
}
