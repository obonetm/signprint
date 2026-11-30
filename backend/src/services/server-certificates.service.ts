import fs from 'fs';
import { X509Certificate } from 'crypto';
import { config } from '../config-schema';
import { logger } from '../lib/logger';

/**
 * Certificados del propio servidor (T-06.1 y T-06.5): el TLS del proxy (`TLS_CERT_FILE`, Docker secret `tls_cert`) y el
 * de la CA de agentes (`AGENT_CA_CERT_FILE`). Solo se leen certificados públicos: la clave TLS la tiene únicamente el
 * proxy. Se usa `crypto.X509Certificate` de Node (sin dependencias). Si el archivo trae la cadena completa, se describe
 * el primer certificado, que es el del servidor.
 *
 * Umbrales de aviso (T-06.5): 30 días (aviso) y 7 días (crítico).
 */

export const SERVER_CERT_WARNING_DAYS = 30;
export const SERVER_CERT_CRITICAL_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export type CertificateLevel = 'ok' | 'warning' | 'critical' | 'expired';

export interface ServerCertificateStatus {
  configured: boolean;
  /** El archivo existe pero no es un certificado PEM legible */
  unreadable: boolean;
  subject: string | null;
  issuer: string | null;
  /** Emisor y titular iguales y firmado por su propia clave */
  selfSigned: boolean;
  notAfter: string | null;
  daysRemaining: number | null;
  level: CertificateLevel;
}

const NOT_CONFIGURED: ServerCertificateStatus = {
  configured: false, unreadable: false, subject: null, issuer: null, selfSigned: false, notAfter: null, daysRemaining: null, level: 'ok',
};

export function levelFor(daysRemaining: number, expired: boolean): CertificateLevel {
  if (expired) return 'expired';
  if (daysRemaining <= SERVER_CERT_CRITICAL_DAYS) return 'critical';
  if (daysRemaining < SERVER_CERT_WARNING_DAYS) return 'warning';
  return 'ok';
}

/** Describe el certificado (el primero del PEM) de `file`. No lanza: un archivo ilegible se marca `unreadable`. */
export function describeCertificateFile(file: string | undefined, now: Date = new Date()): ServerCertificateStatus {
  if (!file) return NOT_CONFIGURED;
  let pem: string;
  try {
    pem = fs.readFileSync(file, 'utf8');
  } catch {
    return NOT_CONFIGURED;
  }
  try {
    const cert = new X509Certificate(pem);
    const notAfter = new Date(cert.validTo);
    const expired = notAfter.getTime() <= now.getTime();
    const daysRemaining = Math.floor((notAfter.getTime() - now.getTime()) / DAY_MS);
    const selfSigned = cert.subject === cert.issuer && cert.verify(cert.publicKey);
    return {
      configured: true, unreadable: false, subject: cert.subject.replace(/\n/g, ', '), issuer: cert.issuer.replace(/\n/g, ', '),
      selfSigned, notAfter: notAfter.toISOString(), daysRemaining, level: levelFor(daysRemaining, expired),
    };
  } catch {
    return { ...NOT_CONFIGURED, configured: true, unreadable: true, level: 'critical' };
  }
}

export interface ServerCertificates {
  tls: ServerCertificateStatus;
  agentCa: ServerCertificateStatus;
}

export function serverCertificates(now: Date = new Date()): ServerCertificates {
  return {
    tls: describeCertificateFile(config.tlsCertFile, now),
    agentCa: describeCertificateFile(config.agentCaCertFile, now),
  };
}

const LABELS: Record<keyof ServerCertificates, string> = {
  tls: 'El certificado TLS del servidor',
  agentCa: 'El certificado de la CA de agentes Windows',
};

/**
 * Trabajo diario (T-06.5): avisa en el log de los certificados del servidor que caducan en menos de 30 días (aviso) o
 * en 7 o menos (error), que ya caducaron o que no se pueden leer, y del TLS autofirmado. El panel de IT muestra lo mismo
 * con `/api/health/details`. Devuelve los avisos (para tests).
 */
export function checkServerCertificates(now: Date = new Date()): { certificate: keyof ServerCertificates; level: CertificateLevel; daysRemaining: number | null }[] {
  const all = serverCertificates(now);
  const warnings: { certificate: keyof ServerCertificates; level: CertificateLevel; daysRemaining: number | null }[] = [];
  for (const key of Object.keys(all) as (keyof ServerCertificates)[]) {
    const s = all[key];
    if (!s.configured) continue;
    const label = LABELS[key];
    if (s.unreadable) {
      logger.error(`[Cron] [CERTIFICADO] ${label} no se puede leer (¿no es un PEM?). Revise el secreto en ./secrets.`);
    } else if (s.level === 'expired') {
      logger.error(`[Cron] [CERTIFICADO] ${label} CADUCÓ el ${s.notAfter!.slice(0, 10)}. Sustitúyalo cuanto antes.`);
    } else if (s.level === 'critical') {
      logger.error(`[Cron] [CERTIFICADO] ${label} caduca en ${s.daysRemaining} día(s) (${s.notAfter!.slice(0, 10)}). Renuévelo ya.`);
    } else if (s.level === 'warning') {
      logger.warn(`[Cron] [CERTIFICADO] ${label} caduca en ${s.daysRemaining} día(s) (${s.notAfter!.slice(0, 10)}). Prepare la renovación.`);
    }
    if (key === 'tls' && s.selfSigned) {
      logger.warn('[Cron] [CERTIFICADO] El certificado TLS del servidor es AUTOFIRMADO: no es apto para producción (T-06.1). Use el de la CA del hospital.');
    }
    if (s.unreadable || s.level !== 'ok') warnings.push({ certificate: key, level: s.level, daysRemaining: s.daysRemaining });
  }
  return warnings;
}
