import { runAsSystem } from '../lib/tenant-context';
import bcrypt from 'bcryptjs';
import { Response } from 'express';
import prisma from '../lib/prisma';

/**
 * Protección de cuenta contra fuerza bruta (además del limitador por IP):
 * tras 5 fallos consecutivos la cuenta se bloquea 15 min; cada 5 fallos más duplica el bloqueo
 * (máx. 2 h). Un acierto restablece el contador. Mientras está bloqueada ni siquiera se
 * comprueba el PIN, así que acertarlo no sirve.
 */

const FAILURES_PER_LOCK = 5;
const BASE_LOCK_MS = 15 * 60 * 1000;
const MAX_LOCK_MS = 2 * 60 * 60 * 1000;

type Account = { id: string; failedAttempts: number; lockedUntil: Date | null };
type Kind = 'user' | 'superAdmin';

/** Actualiza los contadores de bloqueo de un profesional o de un SuperAdmin (mismos campos en ambos modelos). */
function updateAccount(kind: Kind, id: string, data: { failedAttempts?: number | { increment: number }; lockedUntil?: Date | null }): Promise<Account> {
  const select = { id: true, failedAttempts: true, lockedUntil: true } as const;
  return kind === 'user'
    ? prisma.user.update({ where: { id }, data, select })
    : runAsSystem('cuenta de SuperAdmin', () => prisma.superAdmin.update({ where: { id }, data, select }));
}

// Hash bcrypt de una cadena aleatoria: se compara cuando el usuario no existe para que el
// tiempo de respuesta no delate qué cuentas existen.
const DUMMY_HASH = bcrypt.hashSync('no-existe-' + Math.random(), 10);
export const burnDummyHash = (secret: string) => bcrypt.compare(secret, DUMMY_HASH);

export function lockRemainingMs(account: Pick<Account, 'lockedUntil'>): number {
  return account.lockedUntil ? Math.max(0, account.lockedUntil.getTime() - Date.now()) : 0;
}

export function respondLocked(res: Response, remainingMs: number): void {
  const seconds = Math.ceil(remainingMs / 1000);
  res.setHeader('Retry-After', String(seconds));
  res.status(429).json({
    error: `Demasiados intentos fallidos. Cuenta bloqueada temporalmente; inténtelo de nuevo en ${Math.ceil(seconds / 60)} min.`,
    retryAfterSeconds: seconds,
  });
}

/** Registra un fallo. Devuelve los ms de bloqueo si este fallo ha bloqueado la cuenta (0 si no). */
export async function recordFailure(kind: Kind, id: string): Promise<number> {
  const updated = await updateAccount(kind, id, { failedAttempts: { increment: 1 } });

  if (updated.failedAttempts % FAILURES_PER_LOCK !== 0) return 0;

  const lockMs = Math.min(BASE_LOCK_MS * 2 ** (updated.failedAttempts / FAILURES_PER_LOCK - 1), MAX_LOCK_MS);
  await updateAccount(kind, id, { lockedUntil: new Date(Date.now() + lockMs) });
  return lockMs;
}

export async function recordSuccess(kind: Kind, account: Pick<Account, 'id' | 'failedAttempts' | 'lockedUntil'>): Promise<void> {
  if (account.failedAttempts === 0 && !account.lockedUntil) return;
  await updateAccount(kind, account.id, { failedAttempts: 0, lockedUntil: null });
}
