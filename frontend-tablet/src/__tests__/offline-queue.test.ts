import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/api', () => ({ default: { get: vi.fn() }, API_BASE: '' }));

import { cachedOfflineQueueKey, offlineAad, offlineSignBlockReason, sealForServer, OFFLINE_ENVELOPE_ALG } from '../lib/offline-queue';
import { recordServerDate, serverClockState } from '../lib/server-clock';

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

describe('T-07.2/T-07.4 · límites de la firma sin conexión', () => {
  const NOW = Date.parse('2026-11-30T10:00:00Z');
  const fresh = { skewMs: 0, lastContactAt: NOW - 60_000 };

  it('mide el desfase con la cabecera Date del servidor; una cabecera inválida no cambia nada', () => {
    localStorage.removeItem('server_clock');
    recordServerDate('Mon, 30 Nov 2026 10:07:00 GMT', NOW);
    expect(serverClockState()).toEqual({ skewMs: 7 * 60_000, lastContactAt: NOW });
    recordServerDate('no es una fecha', NOW + 1000);
    recordServerDate(undefined, NOW + 1000);
    expect(serverClockState()).toEqual({ skewMs: 7 * 60_000, lastContactAt: NOW });
  });

  it('se puede firmar sin conexión con reloj ajustado, contacto reciente y sitio en la cola', () => {
    expect(offlineSignBlockReason(0, fresh, NOW)).toBeNull();
    expect(offlineSignBlockReason(19, { skewMs: -4 * 60_000, lastContactAt: NOW - 11 * 3600_000 }, NOW)).toBeNull();
  });

  it('desfase de más de 5 min → firma sin conexión desactivada', () => {
    expect(offlineSignBlockReason(0, { ...fresh, skewMs: 6 * 60_000 }, NOW)).toMatch(/reloj de la tablet difiere 6 min/);
    expect(offlineSignBlockReason(0, { ...fresh, skewMs: -6 * 60_000 }, NOW)).toMatch(/difiere 6 min/);
  });

  it('sin medida del reloj o más de 12 h sin contactar con el servidor → no', () => {
    expect(offlineSignBlockReason(0, null, NOW)).toMatch(/no ha podido comprobar su hora/);
    expect(offlineSignBlockReason(0, { skewMs: 0, lastContactAt: NOW - 13 * 3600_000 }, NOW)).toMatch(/más de 12 h sin conectar/);
  });

  it('cola llena (20 por defecto, o lo que diga el servidor) → no', () => {
    expect(offlineSignBlockReason(20, fresh, NOW)).toMatch(/máximo 20/);
    const saved = localStorage.getItem('offline_queue_key')!;
    localStorage.setItem('offline_queue_key', JSON.stringify({ ...JSON.parse(saved), limits: { maxSignatures: 5, maxHours: 8, maxClockSkewMs: 300_000 } }));
    expect(offlineSignBlockReason(5, fresh, NOW)).toMatch(/máximo 5/);
    expect(offlineSignBlockReason(0, { skewMs: 0, lastContactAt: NOW - 9 * 3600_000 }, NOW)).toMatch(/más de 8 h/);
    localStorage.setItem('offline_queue_key', saved);
  });
});