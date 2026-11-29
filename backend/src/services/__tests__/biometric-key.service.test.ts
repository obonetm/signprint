import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

/** T-01.1: la clave PRIVADA biométrica nunca está en el servidor (ni se genera, ni se carga, ni se usa). */
describe('BiometricKeyService (sin clave privada en el servidor)', () => {
  let service: typeof import('../biometric-key.service').BiometricKeyService;
  const dirs: string[] = [];
  const tempDir = (prefix: string) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); dirs.push(d); return d; };
  const useDir = (d: string) => { process.env.BIOMETRIC_KEYS_DIR = d; };

  beforeAll(() => {
    useDir(tempDir('bio-keys-'));
    service = jest.requireActual<typeof import('../biometric-key.service')>('../biometric-key.service').BiometricKeyService;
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

  it('rechaza sobres inválidos con 400', () => {
    for (const bad of ['', 'no-es-base64-json', Buffer.from('{"a":1}').toString('base64'), 123 as unknown as string]) {
      expect(() => service.validateEnvelope(bad)).toThrow();
    }
  });
});
