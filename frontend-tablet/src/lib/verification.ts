import { API_BASE } from './api';

/**
 * Verificación de documentos firmados por su Código Seguro de Verificación (funcionalidad A6).
 * Espejo de backend/src/services/verification.service.ts (normalización del CSV y forma de la respuesta).
 */

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_CHARS = 16;

/** Normaliza lo tecleado: mayúsculas, sin espacios ni guiones, O→0 e I/L→1. null si no puede ser un CSV. */
export function normalizeCsv(input: string): string | null {
  if (input.length > 64) return null;
  const compact = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (compact.length !== CODE_CHARS || [...compact].some(c => !CROCKFORD.includes(c))) return null;
  return compact.match(/.{4}/g)!.join('-');
}

export interface VerificationResult {
  csv: string;
  status: 'VALID' | 'PURGED';
  /** B4: sentido de la decisión del interesado. */
  consent?: 'GRANTED' | 'REJECTED';
  /** B5: consentimiento revocado (el PDF no cambia) y documento de revocación que lo hizo. */
  revocation?: { revokedAt: string; csv: string | null } | null;
  /** B5: este documento es la revocación de otro. */
  revokes?: { csv: string | null } | null;
  department: string;
  template: string | null;
  signedAt: string | null;
  signedPdfSha256: string | null;
  /** E5: huellas de copias anteriores a una renovación del sello de archivo (también válidas). */
  previousPdfSha256s?: string[];
  /** E5: nivel PAdES y caducidad del sello de archivo. */
  padesLevel?: string | null;
  archiveExpiresAt?: string | null;
  /** ADR-0017: sello de tiempo posterior de un documento sellado sin TSA */
  lateTimestampAt?: string | null;
  seal: {
    subject: string;
    issuer: string;
    serial: string | null;
    notBefore: string | null;
    notAfter: string | null;
    selfSigned: boolean;
    /** SEC-9: sellado con el certificado de pruebas del servidor (sin validez legal). Ausente en servidores anteriores. */
    testCertificate?: boolean;
    timestamp: 'STAMPED' | 'UNAVAILABLE' | 'DISABLED' | null;
  } | null;
  signers: Array<{ order: number; role: string; roleLabel: string; status: string; required: boolean; evidenceLevel: string | null }>;
}

export type LookupOutcome =
  | { kind: 'found'; result: VerificationResult }
  | { kind: 'not-found' | 'invalid' | 'rate-limited' | 'error'; message: string };

export async function lookupCsv(csv: string, fetchImpl: typeof fetch = fetch): Promise<LookupOutcome> {
  let res: Response;
  try {
    res = await fetchImpl(`${API_BASE}/api/verify/${encodeURIComponent(csv)}`, { headers: { Accept: 'application/json' }, cache: 'no-store' });
  } catch {
    return { kind: 'error', message: 'No se pudo contactar con el servicio de verificación. Compruebe la conexión.' };
  }
  const body = await res.json().catch(() => ({})) as { error?: string };
  if (res.ok) return { kind: 'found', result: body as unknown as VerificationResult };
  const message = typeof body.error === 'string' ? body.error : 'No se pudo verificar el documento.';
  if (res.status === 404) return { kind: 'not-found', message };
  if (res.status === 400) return { kind: 'invalid', message };
  if (res.status === 429) return { kind: 'rate-limited', message };
  return { kind: 'error', message };
}

/** ¿Puede este navegador calcular el SHA-256? (Web Crypto solo existe en contexto seguro: HTTPS o localhost) */
export const canHashInBrowser = (): boolean => typeof crypto !== 'undefined' && !!crypto.subtle;

/** SHA-256 del archivo, calculado en el navegador: el PDF no se envía a ningún sitio. */
export async function fileSha256(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

/** ADR-0017: texto del sello de tiempo posterior (`day` ya formateado). */
export function lateTimestampText(day: string): string {
  return `Sello de tiempo posterior del ${day}: prueba que el documento ya existía en esa fecha, pero no la hora de la firma.`;
}

export const TIMESTAMP_TEXT: Record<string, string> = {
  STAMPED: 'Incluye sello de tiempo de una autoridad de sellado (TSA): la fecha de la firma es verificable por terceros.',
  UNAVAILABLE: 'Sin sello de tiempo: la autoridad de sellado no respondió al firmar. La fecha es la del servidor del hospital.',
  DISABLED: 'Sin sello de tiempo al firmar: la instalación aún no tenía configurado el servicio de sellado de tiempo. La fecha es la del servidor del hospital.',
};

const DATE_FMT = new Intl.DateTimeFormat('es-ES', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Madrid' });
const DAY_FMT = new Intl.DateTimeFormat('es-ES', { dateStyle: 'long', timeZone: 'Europe/Madrid' });

export function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : DATE_FMT.format(d);
}

export function formatDay(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : DAY_FMT.format(d);
}

/**
 * Nombre legible de un titular/emisor X.509 tal como lo da el motor ("Common Name: X, Organization: Y, Country: ES"):
 * «X — Y». Si no reconoce el formato, lo devuelve tal cual.
 */
export function friendlyName(dn: string): string {
  const field = (label: string) => new RegExp(`${label}: ([^,]+)`).exec(dn)?.[1]?.trim();
  const cn = field('Common Name');
  const org = field('Organization');
  if (cn && org && cn !== org) return `${cn} — ${org}`;
  return cn ?? org ?? dn;
}

/** Lee ?csv= de la URL del QR. */
export function csvFromLocation(search: string): string {
  return new URLSearchParams(search).get('csv') ?? '';
}

/** E5: ¿la huella del archivo corresponde al PDF firmado (versión actual o anterior a una renovación)? */
export function hashMatch(result: Pick<VerificationResult, 'signedPdfSha256' | 'previousPdfSha256s'>, sha256: string): 'current' | 'previous' | null {
  if (sha256 === result.signedPdfSha256) return 'current';
  return result.previousPdfSha256s?.includes(sha256) ? 'previous' : null;
}
