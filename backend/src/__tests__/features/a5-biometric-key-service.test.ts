import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

/** T-01.1: la clave PRIVADA biométrica nunca está en el servidor (ni se genera, ni se carga, ni se usa). */
describe('BiometricKeyService (sin clave privada en el servidor)', () => {
  let service: typeof import('../../services/biometric-key.service').BiometricKeyService;
  const dirs: string[] = [];
  const tempDir = (prefix: string) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); dirs.push(d); return d; };
  const useDir = (d: string) => { process.env.BIOMETRIC_KEYS_DIR = d; };

  beforeAll(() => {
    useDir(tempDir('bio-keys-'));
    service = jest.requireActual<typeof import('../../services/biometric-key.service')>('../../services/biometric-key.service').BiometricKeyService;
  });

  afterAll(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  });

  it('sin claves no genera ninguna: no hay clave del servidor', () => {
    const d = tempDir('bio-none-');
    useDir(d);
    service.init();
    expect(service.getServerKey()).toBeNull();
    expect(fs.readdirSync(d)).toEqual([]);
  });

  it('con una clave privada en el servidor no arranca y remite a la guía de IT', () => {
    const d = tempDir('bio-private-');
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    fs.writeFileSync(path.join(d, 'biometric_private.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }));
    useDir(d);
    expect(() => service.init()).toThrow(/clave PRIVADA biométrica.*IT_DEPLOYMENT_GUIDE/s);
  });

  it('usa la parte pública de la clave anterior pasada a custodia', () => {
    const d = tempDir('bio-custody-');
    const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    fs.writeFileSync(path.join(d, 'biometric_legacy_public.pem'), publicKey.export({ type: 'spki', format: 'pem' }));
    useDir(d);
    service.init();
    expect(service.getServerKey()).toMatchObject({ keyId: expect.stringMatching(/^[0-9a-f]{16}$/) });
  });

  it('no hay ninguna ruta de descifrado en el servidor', () => {
    expect('decrypt' in service).toBe(false);
    expect('hasServerPrivateKey' in service).toBe(false);
  });

  it('sobre v2 (T-01.2): exige keyId y solo admite el algoritmo RSA-OAEP-256+A256GCM', () => {
    const binding = {
      documentId: 'd', documentSha256: 'a'.repeat(64), nonce: 'n'.repeat(43), signatureSha256: ['b'.repeat(64)],
      evidence: [{ source: 'web-pointer', pointerTypes: ['pen'], sampleCount: 120, sampleRateHz: 240, pressureVaries: true, tiltAvailable: true }],
    };
    const base = { v: 2, keyId: '0123456789abcdef', encryptedKey: 'QUJD', iv: Buffer.alloc(12).toString('base64'), ciphertext: Buffer.alloc(20).toString('base64'), binding };
    const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64');
    expect(service.validateEnvelope(enc(base)).v).toBe(2);                                   // sobres guardados sin alg
    expect(service.validateEnvelope(enc({ ...base, alg: 'RSA-OAEP-256+A256GCM' })).v).toBe(2);
    expect(() => service.validateEnvelope(enc({ ...base, alg: 'HPKE-X25519+A256GCM' }))).toThrow(/Algoritmo/);
    const { keyId: _omit, ...withoutKeyId } = base;
    expect(() => service.validateEnvelope(enc(withoutKeyId))).toThrow(/keyId/);
  });

  it('rechaza sobres inválidos con 400', () => {
    for (const bad of ['', 'no-es-base64-json', Buffer.from('{"a":1}').toString('base64'), 123 as unknown as string]) {
      expect(() => service.validateEnvelope(bad)).toThrow();
    }
  });
});
