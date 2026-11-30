import { z } from 'zod';
import prisma from '../lib/prisma';
import { runAsSystem } from '../lib/tenant-context';
import { logger } from '../lib/logger';
import { AppError } from '../errors';
import { CryptoError, decryptString, encryptString } from '../utils/crypto';

/**
 * ADR-0019: certificado de sello ÚNICO del hospital, que sube SuperAdmin («Certificado de sello»).
 *
 * Se guarda en `InstallationSetting` (clave `seal_certificate`, solo app_superadmin por RLS, ADR-0011) como JSON: el
 * .p12 y su contraseña cifrados con CRYPTO_SECRET (cada uno con su contexto) y la ficha pública que devolvió el motor al
 * validarlo. Nunca se escribe en disco ni sale por la API. El backend lo adjunta en cada sellado; sin él, el motor usa
 * su propio certificado (ENGINE_CERT_FILE, o ENGINE_DEV_CERT en desarrollo).
 */

export const SEAL_CERTIFICATE_SETTING_KEY = 'seal_certificate';

const P12_CONTEXT = 'installation:seal_certificate:p12';
const PASSWORD_CONTEXT = 'installation:seal_certificate:password';

const storedSchema = z.object({
  p12: z.string().min(1),
  password: z.string().min(1),
  subject: z.string(),
  issuer: z.string(),
  notAfter: z.string(),
  selfSigned: z.boolean(),
  uploadedAt: z.string(),
});
type Stored = z.infer<typeof storedSchema>;

/** Ficha pública del certificado (sin secretos). */
export type SealCertificateInfo = Omit<Stored, 'p12' | 'password'>;

async function readStored(): Promise<Stored | null> {
  const row = await runAsSystem('certificado de sello del hospital', () =>
    prisma.installationSetting.findUnique({ where: { key: SEAL_CERTIFICATE_SETTING_KEY } }));
  if (!row) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    parsed = null;
  }
  const result = storedSchema.safeParse(parsed);
  if (!result.success) {
    // No se trata como «sin certificado»: el motor sellaría con el suyo sin que nadie lo supiera
    throw new AppError('El certificado de sello guardado está dañado. Vuelva a subirlo en SuperAdmin → Certificado de sello.', 422);
  }
  return result.data;
}

export async function getSealCertificateInfo(): Promise<SealCertificateInfo | null> {
  const stored = await readStored();
  if (!stored) return null;
  const { p12: _p12, password: _password, ...info } = stored;
  return info;
}

/** Guarda el certificado YA VALIDADO por el motor (sustituye al anterior). */
export async function saveSealCertificate(
  p12: Buffer,
  password: string,
  info: { subject: string; issuer: string; notAfter: string; selfSigned: boolean },
  now: Date = new Date(),
): Promise<SealCertificateInfo> {
  const notAfter = new Date(info.notAfter);
  const stored: Stored = {
    p12: encryptString(p12.toString('base64'), P12_CONTEXT),
    password: encryptString(password, PASSWORD_CONTEXT),
    subject: info.subject,
    issuer: info.issuer,
    notAfter: Number.isNaN(notAfter.getTime()) ? '' : notAfter.toISOString(),
    selfSigned: info.selfSigned,
    uploadedAt: now.toISOString(),
  };
  const value = JSON.stringify(stored);
  await runAsSystem('certificado de sello del hospital', () => prisma.installationSetting.upsert({
    where: { key: SEAL_CERTIFICATE_SETTING_KEY },
    update: { value, version: { increment: 1 } },
    create: { key: SEAL_CERTIFICATE_SETTING_KEY, value },
  }));
  const { p12: _p12, password: _password, ...publicInfo } = stored;
  return publicInfo;
}

/**
 * Certificado y contraseña para el motor, o null si SuperAdmin no ha subido ninguno. Si hay uno y no se puede
 * descifrar, la firma falla: nunca se cae en silencio al certificado del motor.
 */
export async function sealCertificateForEngine(): Promise<{ p12: Buffer; password: string } | null> {
  const stored = await readStored();
  if (!stored) return null;
  try {
    return {
      p12: Buffer.from(decryptString(stored.p12, P12_CONTEXT), 'base64'),
      password: decryptString(stored.password, PASSWORD_CONTEXT),
    };
  } catch (error) {
    if (!(error instanceof CryptoError)) throw error;
    logger.error('[Certificado] No se puede descifrar el certificado de sello del hospital (CRYPTO_SECRET distinto o dato dañado).');
    throw new AppError('El certificado de sello guardado no se puede descifrar (CRYPTO_SECRET distinto o dato dañado). Vuelva a subirlo en SuperAdmin → Certificado de sello.', 422);
  }
}
