import crypto, { webcrypto } from 'crypto';
import fs from 'fs';
import path from 'path';
import { config } from '../config-schema';
import { BiometricKeyService } from '../services/biometric-key.service';
import { bindingAad, type BiometricBinding } from '../services/biometric-binding';
import type { EvidenceSummary } from '../services/evidence-level';

/** Resumen de una firma con lápiz activo (N2) y con el dedo (N1). */
export const PEN_EVIDENCE: EvidenceSummary = { source: 'web-pointer', pointerTypes: ['pen'], sampleCount: 240, sampleRateHz: 240, pressureVaries: true, tiltAvailable: true };
export const FINGER_EVIDENCE: EvidenceSummary = { source: 'web-pointer', pointerTypes: ['touch'], sampleCount: 120, sampleRateHz: 62.5, pressureVaries: false, tiltAvailable: false };

/**
 * Réplica del cifrado de la tablet (frontend-tablet/src/lib/crypto.ts). Por defecto usa la clave del servidor
 * (initTestServerKey() antes); se puede pasar otra (p. ej. una de custodia). Con binding genera el
 * sobre v2 (binding en claro y como AAD).
 */
export async function encryptLikeTablet(data: unknown, binding?: BiometricBinding, key?: { pem: string; keyId: string }): Promise<string> {
  const serverKey = BiometricKeyService.getServerKey();
  const { pem, keyId } = key ?? serverKey ?? (() => { throw new Error('sin clave: llame a initTestServerKey()'); })();
  const subtle = webcrypto.subtle;
  const der = Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s/g, ''), 'base64');
  const pub = await subtle.importKey('spki', der, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const aes = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const params = binding ? { name: 'AES-GCM', iv, additionalData: Buffer.from(bindingAad(binding)) } : { name: 'AES-GCM', iv };
  const ct = await subtle.encrypt(params, aes, Buffer.from(JSON.stringify(data)));
  const wrapped = await subtle.encrypt({ name: 'RSA-OAEP' }, pub, await subtle.exportKey('raw', aes));
  return Buffer.from(JSON.stringify({
    ...(binding ? { v: 2, alg: 'RSA-OAEP-256+A256GCM' } : {}),
    keyId,
    encryptedKey: Buffer.from(wrapped).toString('base64'),
    iv: Buffer.from(iv).toString('base64'),
    ciphertext: Buffer.from(ct).toString('base64'),
    ...(binding ? { binding } : {}),
  })).toString('base64');
}

/**
 * T-01.1: el servidor ya no genera ni guarda la clave privada. Para los tests, un par de claves «en custodia»: la
 * pública se deja como `biometric_legacy_public.pem` en BIOMETRIC_KEYS_DIR (lo que queda en el servidor tras pasar
 * su clave a custodia) y la privada solo la tiene el test, como el custodio. 2048 bits: solo para que los tests
 * sean rápidos (la importación de claves de custodia exige 4096).
 */
const custody = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

export function initTestServerKey(): void {
  const dir = config.biometricKeysDir;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'biometric_legacy_public.pem');
  if (!fs.existsSync(file)) fs.writeFileSync(file, custody.publicKey.export({ type: 'spki', format: 'pem' }));
  BiometricKeyService.init();
}

/** Lo que haría el custodio con tools/biometric-escrow: descifrar un sobre de la clave de initTestServerKey(). */
export function decryptLikeCustodian(encoded: string): unknown {
  const env = BiometricKeyService.validateEnvelope(encoded);
  const aesKey = crypto.privateDecrypt(
    { key: custody.privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(env.encryptedKey, 'base64'),
  );
  const data = Buffer.from(env.ciphertext, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, Buffer.from(env.iv, 'base64'));
  decipher.setAuthTag(data.subarray(data.length - 16));
  if (env.binding) decipher.setAAD(Buffer.from(bindingAad(env.binding), 'utf8'));
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]).toString('utf8'));
}
