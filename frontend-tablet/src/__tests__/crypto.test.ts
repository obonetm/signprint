// @vitest-environment node
// En jsdom, WebCrypto de Node rechaza los ArrayBuffer creados en el realm de jsdom: este test corre en
// Node, con `window` apuntando a globalThis y un localStorage en memoria.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindingAad, type BiometricBinding } from '../features/signatures/biometrics/binding';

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

function toPem(spki: ArrayBuffer): string {
  const b64 = btoa(String.fromCharCode(...new Uint8Array(spki)));
  return `-----BEGIN PUBLIC KEY-----\n${b64.match(/.{1,64}/g)!.join('\n')}\n-----END PUBLIC KEY-----\n`;
}

const fromB64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function generateKeyPair(bits = 4096) {
  const pair = await subtle.generateKey(
    { name: 'RSA-OAEP', modulusLength: bits, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['encrypt', 'decrypt']
  );
  return { privateKey: pair.privateKey, pem: toPem(await subtle.exportKey('spki', pair.publicKey)) };
}
// RSA de 4096 bits (ADR-0001) es lento de generar: un par por tamaño para todo el archivo
const keyPairs = new Map<number, ReturnType<typeof generateKeyPair>>();
function makeKeyPair(bits = 4096) {
  if (!keyPairs.has(bits)) keyPairs.set(bits, generateKeyPair(bits));
  return keyPairs.get(bits)!;
}

/** Vinculación de prueba: todo sobre es v2 y la lleva como AAD (A2, ADR-0001). */
const BINDING: BiometricBinding = {
  documentId: 'doc-1', documentSha256: 'a'.repeat(64), nonce: 'N'.repeat(43), signatureSha256: ['b'.repeat(64)],
  evidence: [{ source: 'web-pointer', pointerTypes: ['pen'], sampleCount: 10, sampleRateHz: 60, pressureVaries: true, tiltAvailable: false }],
};

/** Descifra como el custodio: RSA-OAEP para la clave AES y AES-GCM (con la AAD del binding) para el payload. */
async function decrypt(token: string, privateKey: CryptoKey) {
  const payload = JSON.parse(atob(token));
  const rawAes = await subtle.decrypt({ name: 'RSA-OAEP' }, privateKey, fromB64(payload.encryptedKey));
  const aesKey = await subtle.importKey('raw', rawAes, 'AES-GCM', false, ['decrypt']);
  const additionalData = new TextEncoder().encode(bindingAad(payload.binding));
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(payload.iv), additionalData }, aesKey, fromB64(payload.ciphertext));
  return { keyId: payload.keyId, data: JSON.parse(new TextDecoder().decode(plain)) };
}

async function load() {
  vi.resetModules();
  return import('../lib/crypto');
}

describe('cifrado del vector biométrico', () => {
  beforeEach(() => {
    localStorage.clear();
    apiGet.mockReset();
  });

  it('cifra con la clave pública del servidor y solo la privada lo descifra', async () => {
    const { privateKey, pem } = await makeKeyPair();
    apiGet.mockResolvedValue({ data: { keyId: 'k1', pem } });
    const { encryptBiometricData } = await load();

    const vector = { points: [{ x: 1, y: 2, p: 0.5 }], device: 'tablet' };
    const token = await encryptBiometricData(vector, BINDING);

    expect(token).not.toContain('tablet');
    expect(apiGet).toHaveBeenCalledWith('/api/crypto/public-key');
    await expect(decrypt(token, privateKey)).resolves.toEqual({ keyId: 'k1', data: vector });
  });

  it('se niega a cifrar con una clave RSA de menos de 3072 bits (T-01.2)', async () => {
    const { pem } = await makeKeyPair(2048);
    apiGet.mockResolvedValue({ data: { keyId: 'debil', pem } });
    const { encryptBiometricData } = await load();
    await expect(encryptBiometricData({ a: 1 }, BINDING)).rejects.toThrow(/demasiado débil/);
  });

  it('usa la clave en caché (localStorage) sin conexión', async () => {
    const { privateKey, pem } = await makeKeyPair();
    localStorage.setItem('biometric_public_key', JSON.stringify({ keyId: 'cache', pem }));
    const { encryptBiometricData } = await load();

    const token = await encryptBiometricData({ a: 1 }, BINDING);
    expect(apiGet).not.toHaveBeenCalled();
    await expect(decrypt(token, privateKey)).resolves.toEqual({ keyId: 'cache', data: { a: 1 } });
  });

  it('fetchPublicKey guarda la clave y rechaza respuestas incompletas', async () => {
    const { fetchPublicKey } = await load();
    apiGet.mockResolvedValueOnce({ data: { keyId: 'k2', pem: 'PEM' } });
    await fetchPublicKey();
    expect(JSON.parse(localStorage.getItem('biometric_public_key')!)).toEqual({ keyId: 'k2', pem: 'PEM' });

    apiGet.mockResolvedValueOnce({ data: { keyId: 'k3' } });
    await expect(fetchPublicKey()).rejects.toThrow(/inválida/);
  });

  it('sin clave en caché ni red falla con un mensaje claro', async () => {
    apiGet.mockRejectedValue(new Error('Network Error'));
    const { encryptBiometricData } = await load();
    await expect(encryptBiometricData({}, BINDING)).rejects.toThrow(/Conecte la tablet/);
  });

  it('una caché corrupta se ignora y se pide de nuevo al servidor', async () => {
    const { pem } = await makeKeyPair();
    localStorage.setItem('biometric_public_key', '{no es json');
    apiGet.mockResolvedValue({ data: { keyId: 'k4', pem } });
    const { encryptBiometricData } = await load();
    await encryptBiometricData({}, BINDING);
    expect(apiGet).toHaveBeenCalledTimes(1);
  });

  it('prefetchPublicKey no lanza si el servidor no responde', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    apiGet.mockRejectedValue(new Error('down'));
    const { prefetchPublicKey } = await load();
    await expect(prefetchPublicKey()).resolves.toBeUndefined();
  });
});
