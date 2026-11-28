import crypto from 'crypto';
import { config } from '../config-schema';

/**
 * Cifrado de secretos guardados en BD (contraseña del certificado P12, contraseña SMTP).
 *
 * Formato v2:  "v2." + base64url( salt[16] | iv[12] | etiqueta GCM[16] | texto cifrado )
 *  - AES-256-GCM (autenticado): cualquier alteración del dato hace fallar el descifrado.
 *  - La clave se deriva de CRYPTO_SECRET con scrypt y una sal aleatoria por mensaje.
 *  - `context` (p. ej. "p12_password:<tenantId>") se autentica como AAD: un valor cifrado para un
 *    ajuste/departamento no se puede copiar a otro y seguir siendo válido.
 *
 * El formato antiguo (AES-256-CBC sin autenticación, "iv:hex", clave = SHA-256 del secreto) solo se
 * puede LEER para migrarlo (upgrade-ciphertexts); nunca se escribe.
 *
 * Un fallo de descifrado SIEMPRE lanza error: antes se devolvía el texto cifrado como si fuera la
 * contraseña, lo que ocultaba manipulaciones y errores de configuración.
 */

export const V2_PREFIX = 'v2.';
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MIN_SECRET_LENGTH = 16;
const SCRYPT = { N: 16384, r: 8, p: 1 } as const;
const LEGACY_RE = /^[0-9a-f]{32}:[0-9a-f]+$/;

export class CryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CryptoError';
  }
}

function getSecret(): string {
  const secret = config.cryptoSecret;
  if (!secret) {
    throw new CryptoError('No se ha definido CRYPTO_SECRET en las variables de entorno.');
  }
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new CryptoError(`CRYPTO_SECRET es demasiado corto (mínimo ${MIN_SECRET_LENGTH} caracteres).`);
  }
  return secret;
}

// Derivar con scrypt cuesta ~30-50 ms: se cachean las últimas claves por (secreto, sal)
const keyCache = new Map<string, Buffer>();
function deriveKey(secret: string, salt: Buffer): Buffer {
  const id = `${crypto.createHash('sha256').update(secret).digest('hex')}:${salt.toString('hex')}`;
  const cached = keyCache.get(id);
  if (cached) return cached;
  const key = crypto.scryptSync(secret, salt, 32, SCRYPT);
  if (keyCache.size >= 64) keyCache.delete(keyCache.keys().next().value as string);
  keyCache.set(id, key);
  return key;
}

const aad = (context: string) => Buffer.from(`clinicsign:v2:${context}`, 'utf8');

export function isV2Ciphertext(value: string): boolean {
  return typeof value === 'string' && value.startsWith(V2_PREFIX);
}

export function isLegacyCiphertext(value: string): boolean {
  return typeof value === 'string' && LEGACY_RE.test(value);
}

export function encryptString(plain: string, context = ''): string {
  const salt = crypto.randomBytes(SALT_BYTES);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(getSecret(), salt), iv);
  cipher.setAAD(aad(context));
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return V2_PREFIX + Buffer.concat([salt, iv, cipher.getAuthTag(), data]).toString('base64url');
}

export function decryptString(token: string, context = ''): string {
  if (isV2Ciphertext(token)) {
    try {
      const raw = Buffer.from(token.slice(V2_PREFIX.length), 'base64url');
      if (raw.length < SALT_BYTES + IV_BYTES + TAG_BYTES + 1) throw new Error('truncado');
      const salt = raw.subarray(0, SALT_BYTES);
      const iv = raw.subarray(SALT_BYTES, SALT_BYTES + IV_BYTES);
      const tag = raw.subarray(SALT_BYTES + IV_BYTES, SALT_BYTES + IV_BYTES + TAG_BYTES);
      const data = raw.subarray(SALT_BYTES + IV_BYTES + TAG_BYTES);

      const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(getSecret(), salt), iv);
      decipher.setAAD(aad(context));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    } catch (error) {
      if (error instanceof CryptoError) throw error;
      throw new CryptoError('No se pudo descifrar el valor (clave incorrecta, contexto distinto o dato manipulado).');
    }
  }

  if (isLegacyCiphertext(token)) {
    return decryptLegacyCbc(token);
  }

  throw new CryptoError('El valor no tiene un formato cifrado reconocido.');
}

/** Solo lectura del formato antiguo (para migrarlo). CBC no autentica: un fallo de relleno es la única señal. */
function decryptLegacyCbc(token: string): string {
  try {
    const [ivHex, encryptedHex] = token.split(':');
    const key = crypto.createHash('sha256').update(String(getSecret())).digest();
    const decipher = crypto.createDecipheriv('aes-256-cbc', key, Buffer.from(ivHex, 'hex'));
    return decipher.update(encryptedHex, 'hex', 'utf8') + decipher.final('utf8');
  } catch (error) {
    if (error instanceof CryptoError) throw error;
    throw new CryptoError('No se pudo descifrar el valor (formato antiguo).');
  }
}
