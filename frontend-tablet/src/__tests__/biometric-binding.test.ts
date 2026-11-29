// @vitest-environment node
// WebCrypto de Node (como en crypto.test.ts): jsdom no comparte los ArrayBuffer con él.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindingAad, blobSha256, sha256Hex, signatureHashes, type BiometricBinding } from '../features/signatures/biometrics/binding';

const store = new Map<string, string>();
vi.stubGlobal('window', globalThis);
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
  clear: () => { store.clear(); },
});

const apiGet = vi.fn();
vi.mock('../lib/api', () => ({ default: { get: (...args: unknown[]) => apiGet(...args) } }));

const subtle = globalThis.crypto.subtle;
const fromB64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function generateKeyPair(bits = 4096) {
  const pair = await subtle.generateKey(
    { name: 'RSA-OAEP', modulusLength: bits, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['encrypt', 'decrypt']
  );
  const spki = await subtle.exportKey('spki', pair.publicKey);
  const b64 = btoa(String.fromCharCode(...new Uint8Array(spki)));
  return { privateKey: pair.privateKey, pem: `-----BEGIN PUBLIC KEY-----\n${b64}\n-----END PUBLIC KEY-----\n` };
}
// RSA de 4096 bits (ADR-0001) es lento de generar: un par por tamaño para todo el archivo
const keyPairs = new Map<number, ReturnType<typeof generateKeyPair>>();
function makeKeyPair(bits = 4096) {
  if (!keyPairs.has(bits)) keyPairs.set(bits, generateKeyPair(bits));
  return keyPairs.get(bits)!;
}

/** Descifra como el custodio: con la AAD del binding que viaja en claro. */
async function decrypt(token: string, privateKey: CryptoKey, aad?: string) {
  const env = JSON.parse(atob(token));
  const rawAes = await subtle.decrypt({ name: 'RSA-OAEP' }, privateKey, fromB64(env.encryptedKey));
  const aesKey = await subtle.importKey('raw', rawAes, 'AES-GCM', false, ['decrypt']);
  const params: AesGcmParams = aad !== undefined
    ? { name: 'AES-GCM', iv: fromB64(env.iv), additionalData: new TextEncoder().encode(aad) }
    : { name: 'AES-GCM', iv: fromB64(env.iv) };
  return JSON.parse(new TextDecoder().decode(await subtle.decrypt(params, aesKey, fromB64(env.ciphertext))));
}

const binding: BiometricBinding = {
  documentId: 'doc-1',
  documentSha256: 'a'.repeat(64),
  nonce: 'N'.repeat(43),
  signatureSha256: ['b'.repeat(64), 'c'.repeat(64)],
  evidence: [
    { source: 'web-pointer', pointerTypes: ['pen'], sampleCount: 240, sampleRateHz: 240, pressureVaries: true, tiltAvailable: true },
    { source: 'web-pointer', pointerTypes: ['touch'], sampleCount: 120, sampleRateHz: 62.5, pressureVaries: false, tiltAvailable: false },
  ],
};

describe('vinculación del vector biométrico (A2)', () => {
  beforeEach(() => {
    store.clear();
    apiGet.mockReset();
  });

  it('forma canónica de la AAD idéntica a la del servidor (a2-biometric-binding.test.ts)', () => {
    expect(bindingAad(binding)).toBe(`CLINICSIGN-BIO-v2\ndoc-1\n${'a'.repeat(64)}\n${'N'.repeat(43)}\n${'b'.repeat(64)},${'c'.repeat(64)}\nweb-pointer|pen|240|240|1|1;web-pointer|touch|120|62.5|0|0`);
  });

  it('SHA-256 en hexadecimal (vector de prueba estándar) y de un Blob', async () => {
    const abc = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
    expect(await sha256Hex('abc')).toBe(abc);
    expect(await blobSha256(new Blob(['abc']))).toBe(abc);
  });

  it('solo cuenta las imágenes de firma, en orden', async () => {
    const hashes = await signatureHashes([
      { tipo: 'texto', valor: 'Juan' },
      { tipo: 'firma', valor: 'data:image/png;base64,AAAA' },
      { tipo: 'checkbox', valor: 'true' },
      { tipo: 'firma', valor: 'data:image/png;base64,BBBB' },
    ]);
    expect(hashes).toEqual([await sha256Hex('data:image/png;base64,AAAA'), await sha256Hex('data:image/png;base64,BBBB')]);
  });

  it('con binding genera un sobre v2 con el binding en claro y como AAD', async () => {
    const { privateKey, pem } = await makeKeyPair();
    apiGet.mockResolvedValue({ data: { keyId: 'k1', pem } });
    vi.resetModules();
    const { encryptBiometricData } = await import('../lib/crypto');

    const token = await encryptBiometricData({ firma: 1 }, binding);
    const env = JSON.parse(atob(token));
    expect(env.v).toBe(2);
    expect(env.alg).toBe('RSA-OAEP-256+A256GCM'); // T-01.2, ADR-0001
    expect(env.binding).toEqual(binding);
    await expect(decrypt(token, privateKey, bindingAad(binding))).resolves.toEqual({ firma: 1 });
    // Sin la AAD correcta (otro documento, o sin AAD) no descifra
    await expect(decrypt(token, privateKey, bindingAad({ ...binding, documentId: 'doc-2' }))).rejects.toThrow();
    await expect(decrypt(token, privateKey)).rejects.toThrow();
  });

  it('sin binding sigue generando el sobre v1 (documentos reclamados antes de A2)', async () => {
    const { privateKey, pem } = await makeKeyPair();
    apiGet.mockResolvedValue({ data: { keyId: 'k1', pem } });
    vi.resetModules();
    const { encryptBiometricData } = await import('../lib/crypto');

    const token = await encryptBiometricData({ firma: 1 });
    const env = JSON.parse(atob(token));
    expect(env.v).toBeUndefined();
    expect(env.binding).toBeUndefined();
    await expect(decrypt(token, privateKey)).resolves.toEqual({ firma: 1 });
  });
});
