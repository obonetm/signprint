import { useEffect, useState } from 'react';
import type { Document } from '../types';

/**
 * Caducidad de los documentos pendientes (plan de evolución, B6). Espejo de PENDING_EXPIRATION_HOURS y
 * expirationHoursOf en backend/src/services/cron.service.ts: cada plantilla fija sus horas (12 por defecto).
 */
export const DEFAULT_EXPIRATION_HOURS = 12;
/** Se avisa cuando queda el 25 % del plazo, como mucho 2 horas antes. */
const WARNING_FRACTION = 0.25;
const MAX_WARNING_MS = 2 * 60 * 60 * 1000;

export interface ExpiryInfo {
  expiresAt: Date;
  remainingMs: number;
  /** Falta poco: la bandeja lo destaca. */
  warning: boolean;
  label: string;
}

export function describeExpiry(doc: Pick<Document, 'createdAt' | 'template'>, now: number = Date.now()): ExpiryInfo {
  const hours = doc.template?.expirationHours ?? DEFAULT_EXPIRATION_HOURS;
  const totalMs = hours * 60 * 60 * 1000;
  const expiresAt = new Date(new Date(doc.createdAt).getTime() + totalMs);
  const remainingMs = expiresAt.getTime() - now;
  const warning = remainingMs <= Math.min(totalMs * WARNING_FRACTION, MAX_WARNING_MS);
  const mins = Math.max(0, Math.ceil(remainingMs / 60_000));
  const label = remainingMs <= 0
    ? 'Caduca en la próxima revisión'
    : mins < 60 ? `Caduca en ${mins} min`
    : `Caduca en ${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60} min` : ''}`;
  return { expiresAt, remainingMs, warning, label };
}

/** Hora actual que se refresca cada minuto (para que el aviso aparezca sin recargar la bandeja). */
export function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}
