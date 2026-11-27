import fs from 'fs';
import os from 'os';
import path from 'path';
import { webcrypto } from 'crypto';

// Réplica del cifrado de frontend-tablet/src/lib/crypto.ts (WebCrypto)
async function encryptLikeBrowser(pem: string, keyId: string, data: unknown): Promise<string> {
  const subtle = webcrypto.subtle;
  const der = Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s/g, ''), 'base64');
  const pub = await subtle.importKey('spki', der, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const aes = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, aes, new TextEncoder().encode(JSON.stringify(data)));
  const wrapped = await subtle.encrypt({ name: 'RSA-OAEP' }, pub, await subtle.exportKey('raw', aes));
  return Buffer.from(JSON.stringify({
    keyId,
    encryptedKey: Buffer.from(wrapped).toString('base64'),
    iv: Buffer.from(iv).toString('base64'),
    ciphertext: Buffer.from(ct).toString('base64'),
  })).toString('base64');
}

describe('BiometricKeyService (clave del servidor)', () => {
  let dir: string;
  let service: typeof import('../biometric-key.service').BiometricKeyService;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bio-keys-'));
    process.env.BIOMETRIC_KEYS_DIR = dir;
    delete process.env.BIOMETRIC_SERVER_KEY;
    // Se carga después de fijar BIOMETRIC_KEYS_DIR: el módulo lee el entorno al importarse
    service = jest.requireActual<typeof import('../biometric-key.service')>('../biometric-key.service').BiometricKeyService;
    service.init();
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.BIOMETRIC_SERVER_KEY;
  });

  it('descifra en el servidor lo que cifra el navegador con la clave del servidor', async () => {
    const { pem, keyId } = service.getServerKey()!;
    const strokes = [[{ x: 1, y: 2, t: 3, p: 0.5, tiltX: 0, tiltY: 0 }]];
    const envelope = await encryptLikeBrowser(pem, keyId, strokes);
    expect(service.decrypt(envelope)).toEqual(strokes);
  });

  it('guarda la clave privada con permisos 0600 y no la regenera al reiniciar', () => {
    const file = path.join(dir, 'biometric_private.pem');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const before = service.getServerKey()!.keyId;
    service.init();
    expect(service.getServerKey()!.keyId).toBe(before);
    expect(service.hasServerPrivateKey()).toBe(true);
  });

  it('rechaza sobres inválidos con 400', () => {
    for (const bad of ['', 'no-es-base64-json', Buffer.from('{"a":1}').toString('base64'), 123 as unknown as string]) {
      expect(() => service.validateEnvelope(bad)).toThrow();
    }
  });

  it('no descifra un sobre de otra clave (de custodia): 409 ESCROW_ONLY', async () => {
    const { pem } = service.getServerKey()!;
    const envelope = await encryptLikeBrowser(pem, '0123456789abcdef', { a: 1 });
    try { service.decrypt(envelope); fail('debía lanzar'); } catch (e) { expect((e as { code?: string }).code).toBe('ESCROW_ONLY'); }
  });

  it('detecta manipulación del texto cifrado (AES-GCM)', async () => {
    const { pem, keyId } = service.getServerKey()!;
    const env = JSON.parse(Buffer.from(await encryptLikeBrowser(pem, keyId, { a: 1 }), 'base64').toString());
    const ct = Buffer.from(env.ciphertext, 'base64'); ct[0] ^= 0xff; env.ciphertext = ct.toString('base64');
    expect(() => service.decrypt(Buffer.from(JSON.stringify(env)).toString('base64'))).toThrow();
  });

  it('pasada a custodia: solo queda la pública, no descifra y no se regenera otra', () => {
    const custodyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bio-custody-'));
    try {
      process.env.BIOMETRIC_KEYS_DIR = custodyDir;
      service.init();
      const { keyId, pem } = service.getServerKey()!;
      // Procedimiento de la guía: se reparte la privada, se deja la pública y se prohíbe regenerar
      fs.rmSync(path.join(custodyDir, 'biometric_private.pem'));
      fs.writeFileSync(path.join(custodyDir, 'biometric_legacy_public.pem'), pem);
      process.env.BIOMETRIC_SERVER_KEY = 'false';
      service.init();
      expect(service.getServerKey()!.keyId).toBe(keyId);
      expect(service.hasServerPrivateKey()).toBe(false);
      expect(fs.existsSync(path.join(custodyDir, 'biometric_private.pem'))).toBe(false);
    } finally {
      process.env.BIOMETRIC_KEYS_DIR = dir;
      delete process.env.BIOMETRIC_SERVER_KEY;
      service.init();
      fs.rmSync(custodyDir, { recursive: true, force: true });
    }
  });

  it('con BIOMETRIC_SERVER_KEY=false y sin claves no genera ninguna', () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bio-none-'));
    try {
      process.env.BIOMETRIC_KEYS_DIR = emptyDir;
      process.env.BIOMETRIC_SERVER_KEY = 'false';
      service.init();
      expect(service.getServerKey()).toBeNull();
      expect(fs.readdirSync(emptyDir)).toEqual([]);
    } finally {
      process.env.BIOMETRIC_KEYS_DIR = dir;
      delete process.env.BIOMETRIC_SERVER_KEY;
      service.init();
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});
