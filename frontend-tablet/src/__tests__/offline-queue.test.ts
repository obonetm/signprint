import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/api', () => ({ default: { get: vi.fn() }, API_BASE: '' }));

import { cachedOfflineQueueKey, offlineAad, sealForServer, OFFLINE_ENVELOPE_ALG } from '../lib/offline-queue';

/**
 * ADR-0016 (T-07.1): la tablet sella cada firma pendiente para el servidor. Aquí se abre el sobre con la clave privada
 * (como hace backend/src/services/offline-queue.service.ts) y se comprueba que no queda nada legible sin ella.
 */

const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), c => c.charCodeAt(0));
const toPem = (der: ArrayBuffer) => {
  const b64 = btoa(String.fromCharCode(...new Uint8Array(der)));
  return `-----BEGIN PUBLIC KEY-----\n${b64.match(/.{1,64}/g)!.join('\n')}\n-----END PUBLIC KEY-----\n`;
};

let keyPair: CryptoKeyPair;
const KEY_ID = 'ab'.repeat(32);
const BODY = { elements: [{ tipo: 'firma', valor: 'data:image/png;base64,IMAGEN-DE-FIRMA' }], version: 2, signers: [{ name: 'María Pérez', idNumber: '12345678Z' }] };

beforeAll(async () => {
  keyPair = await crypto.subtle.generateKey(
    { name: 'RSA-OAEP', modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt'],
  );
  const spki = await crypto.subtle.exportKey('spki', keyPair.publicKey);
  localStorage.setItem('offline_queue_key', JSON.stringify({ keyId: KEY_ID, alg: OFFLINE_ENVELOPE_ALG, publicKeyPem: toPem(spki) }));
});
afterEach(() => vi.restoreAllMocks());

async function open(envelope: Awaited<ReturnType<typeof sealForServer>>, aad: string) {
  const rawKey = await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, keyPair.privateKey, fromB64url(envelope.encryptedKey));
  const aesKey = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['decrypt']);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64url(envelope.iv), additionalData: new TextEncoder().encode(aad) }, aesKey, fromB64url(envelope.ciphertext),
  );
  return JSON.parse(new TextDecoder().decode(plain)) as { authToken: string; body: unknown };
}

describe('ADR-0016 · cola sellada para el servidor', () => {
  it('el sobre solo se abre con la clave privada del servidor y lleva la firma y la sesión dentro', async () => {
    const envelope = await sealForServer('tenant-1', 'doc-1', 'jwt-del-profesional', BODY);
    expect(envelope).toMatchObject({ v: 1, alg: OFFLINE_ENVELOPE_ALG, keyId: KEY_ID });
    expect(envelope.signatureId).toMatch(/^[0-9a-f-]{36}$/);
    expect(fromB64url(envelope.iv)).toHaveLength(12);

    const content = await open(envelope, offlineAad('tenant-1', 'doc-1', envelope.signatureId));
    expect(content).toEqual({ authToken: 'jwt-del-profesional', body: BODY });
  });

  it('lo guardado no contiene en claro la firma, el nombre, el DNI ni el JWT', async () => {
    const stored = JSON.stringify(await sealForServer('tenant-1', 'doc-1', 'jwt-del-profesional', BODY));
    for (const secret of ['IMAGEN-DE-FIRMA', 'María', 'Pérez', '12345678Z', 'jwt-del-profesional']) expect(stored).not.toContain(secret);
  });

  it('un sobre de un documento no se abre para otro (AAD)', async () => {
    const envelope = await sealForServer('tenant-1', 'doc-1', 'jwt', BODY);
    await expect(open(envelope, offlineAad('tenant-1', 'doc-OTRO', envelope.signatureId))).rejects.toBeDefined();
  });

  it('cada firma lleva su propio id y su propia clave', async () => {
    const a = await sealForServer('tenant-1', 'doc-1', 'jwt', BODY);
    const b = await sealForServer('tenant-1', 'doc-1', 'jwt', BODY);
    expect(a.signatureId).not.toBe(b.signatureId);
    expect(a.encryptedKey).not.toBe(b.encryptedKey);
  });

  it('sin la clave de la cola no se sella (y la firma no se guarda en claro)', async () => {
    const saved = localStorage.getItem('offline_queue_key');
    localStorage.removeItem('offline_queue_key');
    expect(cachedOfflineQueueKey()).toBeNull();
    await expect(sealForServer('tenant-1', 'doc-1', 'jwt', BODY)).rejects.toThrow(/no está preparada/);
    localStorage.setItem('offline_queue_key', saved!);
  });
});
