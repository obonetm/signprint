import { runAsTenant } from '../lib/tenant-context';
import { forEachTenant } from '../lib/tenant-jobs';
import { promises as fsAsync } from 'fs';
import path from 'path';
import prisma from '../lib/prisma';
import { CryptoError, decryptString } from '../utils/crypto';
import { settingContext } from './settings-security';
import { TsaService } from './tsa.service';
import { logger } from '../lib/logger';

/**
 * Caducidad del certificado de sellado del departamento (L7).
 *
 * La fecha `notAfter` la devuelve el motor al validar el certificado (`/api/pdf/validate-cert`) y se guarda
 * como ajuste INTERNO `p12_not_after`: no está en la lista blanca de `PUT /api/settings`, así que solo lo
 * escribe la subida del certificado. El panel IT la muestra (`GET /api/certificate`) y el cron diario avisa
 * en el log cuando faltan menos de `CERT_EXPIRY_WARNING_DAYS` días.
 */
export const CERT_NOT_AFTER_SETTING = 'p12_not_after';
export const CERT_EXPIRY_WARNING_DAYS = 30;
/** T-06.5: a partir de aquí el aviso es crítico (error en el log) */
export const CERT_EXPIRY_CRITICAL_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

export const certificatePath = (tenantId: string) => path.join(process.cwd(), 'uploads', 'certs', `${tenantId}.p12`);

export interface CertificateStatus {
  configured: boolean;
  notAfter: string | null;
  daysRemaining: number | null;
  expiringSoon: boolean;
  expired: boolean;
}

/** Guarda la caducidad validada por el motor (ISO 8601). Una fecha que no se entiende no se guarda. */
async function recordCertificateExpiryUnscoped(tenantId: string, notAfter: string): Promise<void> {
  const date = new Date(notAfter);
  if (Number.isNaN(date.getTime())) {
    logger.warn(`[Certificado] El motor devolvió una caducidad no válida para el departamento ${tenantId}: ${notAfter}`);
    return;
  }
  const value = date.toISOString();
  await prisma.setting.upsert({
    where: { tenantId_key: { tenantId, key: CERT_NOT_AFTER_SETTING } },
    update: { value, version: { increment: 1 } },
    create: { tenantId, key: CERT_NOT_AFTER_SETTING, value },
  });
}

export function describeExpiry(notAfter: string | null, now: Date = new Date()): Omit<CertificateStatus, 'configured'> {
  const date = notAfter ? new Date(notAfter) : null;
  if (!date || Number.isNaN(date.getTime())) {
    return { notAfter: null, daysRemaining: null, expiringSoon: false, expired: false };
  }
  const daysRemaining = Math.floor((date.getTime() - now.getTime()) / DAY_MS);
  const expired = date.getTime() <= now.getTime();
  return { notAfter: date.toISOString(), daysRemaining, expired, expiringSoon: !expired && daysRemaining < CERT_EXPIRY_WARNING_DAYS };
}

async function getCertificateStatusUnscoped(tenantId: string, now: Date = new Date()): Promise<CertificateStatus> {
  const configured = await fsAsync.access(certificatePath(tenantId)).then(() => true).catch(() => false);
  if (!configured) return { configured, notAfter: null, daysRemaining: null, expiringSoon: false, expired: false };
  const setting = await prisma.setting.findUnique({ where: { tenantId_key: { tenantId, key: CERT_NOT_AFTER_SETTING } } });
  return { configured, ...describeExpiry(setting?.value ?? null, now) };
}

/**
 * Certificados subidos antes de guardar la caducidad: se valida el archivo con el motor para obtenerla.
 * Devuelve la fecha o null (sin contraseña, motor caído o certificado ya no válido: lo dice el log).
 */
async function backfillExpiry(tenantId: string): Promise<string | null> {
  const pass = await prisma.setting.findUnique({ where: { tenantId_key: { tenantId, key: 'p12_password' } } });
  if (!pass?.value) return null;
  try {
    const password = decryptString(pass.value, settingContext('p12_password', tenantId));
    const info = await TsaService.validateCertificate(await fsAsync.readFile(certificatePath(tenantId)), password);
    await recordCertificateExpiry(tenantId, info.not_after);
    return info.not_after;
  } catch (error: unknown) {
    const reason = error instanceof CryptoError ? 'no se puede descifrar su contraseña' : (error as Error)?.message ?? String(error);
    logger.warn(`[Cron] [CERTIFICADO] No se pudo comprobar la caducidad del certificado del departamento ${tenantId}: ${reason}`);
    return null;
  }
}

/**
 * Revisa los certificados de todos los departamentos activos y avisa en el log de los que caducan en menos
 * de CERT_EXPIRY_WARNING_DAYS días o ya han caducado. Devuelve los avisos emitidos (para tests y métricas).
 */
export async function checkCertificateExpiry(now: Date = new Date()): Promise<{ tenantId: string; daysRemaining: number; expired: boolean }[]> {
  const warnings: { tenantId: string; daysRemaining: number; expired: boolean }[] = [];

  // Departamento a departamento (T-02.3, ADR-0011): cada uno con su contexto
  await forEachTenant('cron: caducidad de certificados', async (tenant) => {
    try {
      let status = await getCertificateStatus(tenant.id, now);
      if (!status.configured) return;
      if (status.notAfter === null) {
        const notAfter = await backfillExpiry(tenant.id);
        if (!notAfter) return;
        status = { configured: true, ...describeExpiry(notAfter, now) };
      }
      if (status.expired) {
        logger.error(`[Cron] [CERTIFICADO] El certificado de sellado de "${tenant.name}" CADUCÓ el ${status.notAfter!.slice(0, 10)}: no se podrá firmar hasta subir uno nuevo.`);
        warnings.push({ tenantId: tenant.id, daysRemaining: status.daysRemaining!, expired: true });
      } else if (status.expiringSoon) {
        // T-06.5: a 7 días o menos, error (crítico); antes, aviso
        const log = status.daysRemaining! <= CERT_EXPIRY_CRITICAL_DAYS ? logger.error.bind(logger) : logger.warn.bind(logger);
        log(`[Cron] [CERTIFICADO] El certificado de sellado de "${tenant.name}" caduca en ${status.daysRemaining} día(s) (${status.notAfter!.slice(0, 10)}). Renuévelo y súbalo en Configuración.`);
        warnings.push({ tenantId: tenant.id, daysRemaining: status.daysRemaining!, expired: false });
      }
    } catch (error) {
      logger.error({ err: error }, `[Cron] No se pudo revisar el certificado del departamento ${tenant.id}`);
    }
  }, { isActive: true });
  return warnings;
}



/** Con el contexto del departamento que recibe (RLS, ADR-0011), se llame desde donde se llame. */
export const recordCertificateExpiry: typeof recordCertificateExpiryUnscoped = (tenantId, ...rest) => runAsTenant(tenantId, () => recordCertificateExpiryUnscoped(tenantId, ...rest));

/** Con el contexto del departamento que recibe (RLS, ADR-0011), se llame desde donde se llame. */
export const getCertificateStatus: typeof getCertificateStatusUnscoped = (tenantId, ...rest) => runAsTenant(tenantId, () => getCertificateStatusUnscoped(tenantId, ...rest));
