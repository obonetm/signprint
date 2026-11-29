import { runAsSystem } from '../lib/tenant-context';
import prisma from '../lib/prisma';
import { PRODUCT_NAME } from '../constants';
import { AppError } from '../errors';
import { encryptString, decryptString } from '../utils/crypto';
import {
  backupCodesLeft, consumeBackupCode, generateBackupCodes, generateTotpSecret, otpauthUrl, verifyTotp,
} from './totp.service';
import { config } from '../config-schema';

/**
 * E2 · Verificación en dos pasos (TOTP) para IT y SuperAdmin.
 *
 * - Alta en dos fases: `setup` guarda un secreto pendiente y devuelve el otpauth://; `enable` lo activa al
 *   comprobar un primer código y entrega 10 códigos de respaldo de un solo uso.
 * - En el login, con TOTP activado, hace falta el código (o uno de respaldo) además del PIN/contraseña.
 * - ADMIN_2FA_REQUIRED=true la hace obligatoria: IT y SuperAdmin sin TOTP solo pueden activarlo.
 * - Un código ya usado no se acepta otra vez (último paso de tiempo guardado).
 */

export type TwoFactorKind = 'user' | 'superAdmin';
const ISSUER = PRODUCT_NAME;
const ctx = (kind: TwoFactorKind) => `totp-${kind}`;

export const isAdmin2faRequired = (): boolean => config.admin2faRequired;

interface TotpFields {
  id: string;
  totpSecretEnc: string | null;
  totpPendingEnc: string | null;
  totpEnabledAt: Date | null;
  totpLastStep: number | null;
  totpBackupCodes: string | null;
}
type TotpUpdate = Partial<Omit<TotpFields, 'id'>>;

const SELECT = { id: true, totpSecretEnc: true, totpPendingEnc: true, totpEnabledAt: true, totpLastStep: true, totpBackupCodes: true } as const;

async function load(kind: TwoFactorKind, id: string): Promise<TotpFields> {
  const row = kind === 'user'
    ? await prisma.user.findUnique({ where: { id }, select: SELECT })
    : await runAsSystem('cuenta de SuperAdmin', () => prisma.superAdmin.findUnique({ where: { id }, select: SELECT }));
  if (!row) throw new AppError('Cuenta no encontrada.', 404);
  return row;
}

async function save(kind: TwoFactorKind, id: string, data: TotpUpdate): Promise<void> {
  if (kind === 'user') await prisma.user.update({ where: { id }, data });
  else await runAsSystem('cuenta de SuperAdmin', () => prisma.superAdmin.update({ where: { id }, data }));
}

export async function twoFactorStatus(kind: TwoFactorKind, id: string) {
  const a = await load(kind, id);
  return { enabled: !!a.totpEnabledAt, enabledAt: a.totpEnabledAt, backupCodesLeft: backupCodesLeft(a.totpBackupCodes), required: isAdmin2faRequired() };
}

export async function setupTwoFactor(kind: TwoFactorKind, id: string, accountLabel: string) {
  const a = await load(kind, id);
  if (a.totpEnabledAt) throw new AppError('La verificación en dos pasos ya está activada. Desactívela antes de configurar otra app.', 409, 'TOTP_ALREADY_ENABLED');
  const secret = generateTotpSecret();
  await save(kind, id, { totpPendingEnc: encryptString(secret, ctx(kind)) });
  return { secret, otpauthUrl: otpauthUrl(ISSUER, accountLabel, secret) };
}

export async function enableTwoFactor(kind: TwoFactorKind, id: string, code: unknown) {
  const a = await load(kind, id);
  if (a.totpEnabledAt) throw new AppError('La verificación en dos pasos ya está activada.', 409, 'TOTP_ALREADY_ENABLED');
  if (!a.totpPendingEnc) throw new AppError('Primero genere el código QR (configurar).', 409, 'TOTP_SETUP_REQUIRED');
  const secret = decryptString(a.totpPendingEnc, ctx(kind));
  const step = verifyTotp(secret, code, null);
  if (step === null) throw new AppError('El código no es correcto. Compruebe la hora del móvil y vuelva a intentarlo.', 400, 'TOTP_INVALID');
  const backup = generateBackupCodes();
  await save(kind, id, {
    totpSecretEnc: a.totpPendingEnc, totpPendingEnc: null, totpEnabledAt: new Date(), totpLastStep: step, totpBackupCodes: backup.stored,
  });
  return { backupCodes: backup.codes };
}

export async function disableTwoFactor(kind: TwoFactorKind, id: string) {
  await save(kind, id, { totpSecretEnc: null, totpPendingEnc: null, totpEnabledAt: null, totpLastStep: null, totpBackupCodes: null });
}

export async function regenerateBackupCodes(kind: TwoFactorKind, id: string) {
  const a = await load(kind, id);
  if (!a.totpEnabledAt) throw new AppError('La verificación en dos pasos no está activada.', 409, 'TOTP_NOT_ENABLED');
  const backup = generateBackupCodes();
  await save(kind, id, { totpBackupCodes: backup.stored });
  return { backupCodes: backup.codes };
}

export type SecondFactorResult = 'not-enabled' | 'missing' | 'ok' | 'ok-backup' | 'invalid';

/**
 * Comprueba el segundo factor de una cuenta (código TOTP de 6 dígitos o código de respaldo).
 * Con éxito actualiza el último paso usado o gasta el código de respaldo.
 */
export async function checkSecondFactor(kind: TwoFactorKind, account: TotpFields, code: unknown): Promise<SecondFactorResult> {
  if (!account.totpEnabledAt || !account.totpSecretEnc) return 'not-enabled';
  if (typeof code !== 'string' || !code.trim()) return 'missing';
  const value = code.trim();
  if (/^\d{6}$/.test(value)) {
    const step = verifyTotp(decryptString(account.totpSecretEnc, ctx(kind)), value, account.totpLastStep);
    if (step === null) return 'invalid';
    await save(kind, account.id, { totpLastStep: step });
    return 'ok';
  }
  const remaining = consumeBackupCode(account.totpBackupCodes, value);
  if (remaining === null) return 'invalid';
  await save(kind, account.id, { totpBackupCodes: remaining });
  return 'ok-backup';
}
