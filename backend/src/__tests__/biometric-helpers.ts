import crypto, { webcrypto } from 'crypto';
import prisma from '../lib/prisma';
import { runAsTenant } from '../lib/tenant-context';
import { BiometricKeyService, keyIdOf } from '../services/biometric-key.service';
import { bindingAad, type BiometricBinding } from '../services/biometric-binding';
import type { EvidenceSummary } from '../services/evidence-level';

/** Resumen de una firma con lápiz activo (N2) y con el dedo (N1). */
export const PEN_EVIDENCE: EvidenceSummary = { source: 'web-pointer', pointerTypes: ['pen'], sampleCount: 240, sampleRateHz: 240, pressureVaries: true, tiltAvailable: true };
export const FINGER_EVIDENCE: EvidenceSummary = { source: 'web-pointer', pointerTypes: ['touch'], sampleCount: 120, sampleRateHz: 62.5, pressureVaries: false, tiltAvailable: false };

/**
 * T-01.1: el servidor nunca tiene la clave privada. Para los tests, un par de claves «en custodia»: la pública se
 * registra en cada departamento (addTestCustodyKey, como la importa IT) y la privada solo la tiene el test, como el
 * custodio. 2048 bits: solo para que los tests sean rápidos (la importación por la API exige 4096).
 */
const custody = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
export const TEST_CUSTODY_KEY = {
  pem: custody.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  keyId: keyIdOf(custody.publicKey),
};

/** Deja la clave de custodia de los tests como vigente en el departamento (lo que hace IT al importarla). */
export async function addTestCustodyKey(tenantId: string): Promise<void> {
  await runAsTenant(tenantId, () => prisma.biometricKey.create({
    data: { tenantId, keyId: TEST_CUSTODY_KEY.keyId, publicPem: TEST_CUSTODY_KEY.pem, label: 'Clave de los tests' },
  }));
}

/**
 * Réplica del cifrado de la tablet (frontend-tablet/src/lib/crypto.ts). Por defecto usa la clave de custodia de los
 * tests; se puede pasar otra. Con binding genera el sobre v2 (binding en claro y como AAD); sin él, un sobre sin
 * vinculación que el servidor debe rechazar.
 */
export async function encryptLikeTablet(data: unknown, binding?: BiometricBinding, key: { pem: string; keyId: string } = TEST_CUSTODY_KEY): Promise<string> {
  const { pem, keyId } = key;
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

/** Lo que haría el custodio con tools/biometric-escrow: descifrar un sobre de la clave de custodia de los tests. */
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
