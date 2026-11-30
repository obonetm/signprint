import { promises as fsAsync } from 'fs';
import path from 'path';
import { logger } from '../lib/logger';
import { getSealCertificateInfo } from './seal-certificate.service';

/**
 * Caducidad del certificado de sello del hospital (L7, ADR-0018).
 *
 * Hay un único certificado para toda la instalación, que sube SuperAdmin. La caducidad la devuelve el motor al
 * validarlo y se guarda con él. El panel de IT la muestra (`GET /api/certificate`), el de SuperAdmin también, y el
 * cron diario avisa en el log cuando faltan menos de `CERT_EXPIRY_WARNING_DAYS` días.
 */
export const CERT_EXPIRY_WARNING_DAYS = 30;
/** T-06.5: a partir de aquí el aviso es crítico (error en el log) */
export const CERT_EXPIRY_CRITICAL_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Directorio de los certificados por departamento que se usaban antes del ADR-0018 (ya no se leen). */
export const legacyCertificatesDir = () => path.join(process.cwd(), 'uploads', 'certs');
/** Certificado por departamento anterior al ADR-0018: al borrar el departamento se archiva con sus archivos. */
export const certificatePath = (tenantId: string) => path.join(legacyCertificatesDir(), `${tenantId}.p12`);

export interface CertificateStatus {
  configured: boolean;
  subject: string | null;
  issuer: string | null;
  notAfter: string | null;
  daysRemaining: number | null;
  expiringSoon: boolean;
  expired: boolean;
  uploadedAt: string | null;
}

export function describeExpiry(notAfter: string | null, now: Date = new Date()): Pick<CertificateStatus, 'notAfter' | 'daysRemaining' | 'expiringSoon' | 'expired'> {
  const date = notAfter ? new Date(notAfter) : null;
  if (!date || Number.isNaN(date.getTime())) {
    return { notAfter: null, daysRemaining: null, expiringSoon: false, expired: false };
  }
  const daysRemaining = Math.floor((date.getTime() - now.getTime()) / DAY_MS);
  const expired = date.getTime() <= now.getTime();
  return { notAfter: date.toISOString(), daysRemaining, expired, expiringSoon: !expired && daysRemaining < CERT_EXPIRY_WARNING_DAYS };
}

/** Estado del certificado del hospital, sin ningún secreto. */
export async function getCertificateStatus(now: Date = new Date()): Promise<CertificateStatus> {
  const info = await getSealCertificateInfo();
  if (!info) {
    return { configured: false, subject: null, issuer: null, notAfter: null, daysRemaining: null, expiringSoon: false, expired: false, uploadedAt: null };
  }
  return { configured: true, subject: info.subject, issuer: info.issuer, uploadedAt: info.uploadedAt, ...describeExpiry(info.notAfter, now) };
}

/** Certificados por departamento que quedan en disco de antes del ADR-0018. */
async function legacyCertificateCount(): Promise<number> {
  try {
    const files = await fsAsync.readdir(legacyCertificatesDir());
    return files.filter(f => f.endsWith('.p12')).length;
  } catch {
    return 0;
  }
}

/**
 * Revisa el certificado del hospital y avisa en el log si caduca en menos de CERT_EXPIRY_WARNING_DAYS días o ya ha
 * caducado. Devuelve el aviso emitido (para tests y métricas) o null.
 */
export async function checkCertificateExpiry(now: Date = new Date()): Promise<{ daysRemaining: number; expired: boolean } | null> {
  const status = await getCertificateStatus(now);
  if (!status.configured) {
    const legacy = await legacyCertificateCount();
    if (legacy > 0) {
      logger.error(`[Cron] [CERTIFICADO] Hay ${legacy} certificado(s) por departamento de una versión anterior que ya no se usan, y no hay certificado del hospital en SuperAdmin → Certificado de sello. Súbalo allí y borre uploads/certs.`);
    }
    return null;
  }
  if (status.notAfter === null) return null;
  if (status.expired) {
    logger.error(`[Cron] [CERTIFICADO] El certificado de sello del hospital CADUCÓ el ${status.notAfter.slice(0, 10)}: no se podrá firmar hasta subir uno nuevo en SuperAdmin.`);
    return { daysRemaining: status.daysRemaining!, expired: true };
  }
  if (status.expiringSoon) {
    // T-06.5: a 7 días o menos, error (crítico); antes, aviso
    const log = status.daysRemaining! <= CERT_EXPIRY_CRITICAL_DAYS ? logger.error.bind(logger) : logger.warn.bind(logger);
    log(`[Cron] [CERTIFICADO] El certificado de sello del hospital caduca en ${status.daysRemaining} día(s) (${status.notAfter.slice(0, 10)}). Renuévelo y súbalo en SuperAdmin → Certificado de sello.`);
    return { daysRemaining: status.daysRemaining!, expired: false };
  }
  return null;
}
