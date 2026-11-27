import crypto from 'crypto';

/**
 * E2 · Códigos TOTP (RFC 6238: HMAC-SHA1, 6 dígitos, 30 s), compatibles con Google/Microsoft Authenticator,
 * FreeOTP, Aegis… Sin dependencias: la implementación es corta y está probada con los vectores del RFC.
 */

const STEP_SECONDS = 30;
const DIGITS = 6;
/** Se acepta el paso anterior y el siguiente (±30 s de desfase de reloj). */
const WINDOW = 1;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error('base32 no válido');
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

/** Secreto nuevo de 160 bits en base32. */
export const generateTotpSecret = (): string => base32Encode(crypto.randomBytes(20));

export function hotp(secret: Buffer, counter: number, digits = DIGITS, algorithm = 'sha1'): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = crypto.createHmac(algorithm, secret).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const code = (mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits;
  return code.toString().padStart(digits, '0');
}

export const currentStep = (nowMs = Date.now()): number => Math.floor(nowMs / 1000 / STEP_SECONDS);

/**
 * Comprueba un código. Devuelve el paso de tiempo que coincide (para impedir reutilizarlo) o null.
 * `lastStep`: último paso ya usado por la cuenta; un código de ese paso o anterior se rechaza (repetición).
 */
export function verifyTotp(secretBase32: string, code: unknown, lastStep: number | null, nowMs = Date.now()): number | null {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const secret = base32Decode(secretBase32);
  const now = currentStep(nowMs);
  for (let delta = -WINDOW; delta <= WINDOW; delta++) {
    const step = now + delta;
    if (lastStep !== null && step <= lastStep) continue;
    const expected = hotp(secret, step);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(code))) return step;
  }
  return null;
}

export function otpauthUrl(issuer: string, account: string, secretBase32: string): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secretBase32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
}

// ── Códigos de respaldo (un solo uso) ─────────────────────────────────────

const BACKUP_COUNT = 10;
const BACKUP_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // sin 0/o, 1/l/i
const hashBackup = (code: string) => crypto.createHash('sha256').update(code.toLowerCase().replace(/[^a-z0-9]/g, '')).digest('hex');

function randomBackupCode(): string {
  const bytes = crypto.randomBytes(8);
  const chars = Array.from(bytes, b => BACKUP_ALPHABET[b % BACKUP_ALPHABET.length]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

/** 10 códigos nuevos: en claro para mostrarlos una vez, y sus hashes (JSON) para guardar. */
export function generateBackupCodes(): { codes: string[]; stored: string } {
  const codes = Array.from({ length: BACKUP_COUNT }, randomBackupCode);
  return { codes, stored: JSON.stringify(codes.map(hashBackup)) };
}

/** Si el código es uno de los de respaldo, devuelve la lista sin él (JSON); si no, null. */
export function consumeBackupCode(stored: string | null, code: unknown): string | null {
  if (!stored || typeof code !== 'string' || code.length > 20) return null;
  let hashes: string[];
  try { hashes = JSON.parse(stored) as string[]; } catch { return null; }
  const h = hashBackup(code);
  const idx = hashes.findIndex(x => x.length === h.length && crypto.timingSafeEqual(Buffer.from(x), Buffer.from(h)));
  if (idx < 0) return null;
  hashes.splice(idx, 1);
  return JSON.stringify(hashes);
}

export function backupCodesLeft(stored: string | null): number {
  try { return stored ? (JSON.parse(stored) as string[]).length : 0; } catch { return 0; }
}
