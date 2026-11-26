import { webcrypto } from 'crypto';
import { BiometricKeyService } from '../services/biometric-key.service';
import { bindingAad, type BiometricBinding } from '../services/biometric-binding';
import type { EvidenceSummary } from '../services/evidence-level';

/** Resumen de una firma con lápiz activo (N2) y con el dedo (N1). */
export const PEN_EVIDENCE: EvidenceSummary = { source: 'web-pointer', pointerTypes: ['pen'], sampleCount: 240, sampleRateHz: 240, pressureVaries: true, tiltAvailable: true };
export const FINGER_EVIDENCE: EvidenceSummary = { source: 'web-pointer', pointerTypes: ['touch'], sampleCount: 120, sampleRateHz: 62.5, pressureVaries: false, tiltAvailable: false };

/**
 * Réplica del cifrado de la tablet (frontend-tablet/src/lib/crypto.ts). Por defecto usa la clave del servidor
 * (BiometricKeyService.init() antes); se puede pasar otra (p. ej. una de custodia). Con binding genera el
 * sobre v2 (binding en claro y como AAD).
 */
export async function encryptLikeTablet(data: unknown, binding?: BiometricBinding, key?: { pem: string; keyId: string }): Promise<string> {
  const serverKey = BiometricKeyService.getServerKey();
  const { pem, keyId } = key ?? serverKey ?? (() => { throw new Error('sin clave: llame a BiometricKeyService.init()'); })();
  const subtle = webcrypto.subtle;
  const der = Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s/g, ''), 'base64');
  const pub = await subtle.importKey('spki', der, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const aes = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const params = binding ? { name: 'AES-GCM', iv, additionalData: Buffer.from(bindingAad(binding)) } : { name: 'AES-GCM', iv };
  const ct = await subtle.encrypt(params, aes, Buffer.from(JSON.stringify(data)));
  const wrapped = await subtle.encrypt({ name: 'RSA-OAEP' }, pub, await subtle.exportKey('raw', aes));
  return Buffer.from(JSON.stringify({
    ...(binding ? { v: 2 } : {}),
    keyId,
    encryptedKey: Buffer.from(wrapped).toString('base64'),
    iv: Buffer.from(iv).toString('base64'),
    ciphertext: Buffer.from(ct).toString('base64'),
    ...(binding ? { binding } : {}),
  })).toString('base64');
}
