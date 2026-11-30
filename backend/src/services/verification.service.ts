import { runAsSystem } from '../lib/tenant-context';
import { decodeJson } from '../lib/json-column';
import crypto from 'crypto';
import prisma from '../lib/prisma';
import { logger } from '../lib/logger';
import { SIGNER_ROLE_LABEL } from './signer-slots';
import { DOCUMENT_STATUS, PURGED_FILENAME } from '../constants';
import type { TimestampStatus } from './tsa.service';
import { config, configFrom } from '../config-schema';

/** URL base segura para el QR: solo http(s)://host[:puerto] con caracteres de nombre de host (nada de &, ", %, espacios…). */
const LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
const BASE_URL_RE = new RegExp(`^https?://${LABEL}(?:\\.${LABEL})*(?::\\d{1,5})?$`);
export const isSafeBaseUrl = (url: string): boolean => BASE_URL_RE.test(url);

/**
 * Código Seguro de Verificación (funcionalidad A6).
 *
 * Cada documento firmado recibe un CSV aleatorio de 80 bits (16 caracteres en base32 de Crockford, en
 * 4 grupos) que el motor imprime en el pie de cada página junto a un QR con la URL de /verificar.
 * La página de verificación calcula el SHA-256 del PDF EN EL NAVEGADOR (el archivo no se sube) y lo
 * compara con el que devuelve GET /api/verify/:csv. La respuesta no lleva datos del paciente ni nombres:
 * solo estado, departamento, plantilla, fecha, roles de los firmantes, huella y datos del sello.
 */

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_CHARS = 16;
export const VERIFICATION_CODE_RE = /^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){3}$/;

/** CSV nuevo: 80 bits aleatorios → 16 caracteres base32 de Crockford en grupos de 4 (XXXX-XXXX-XXXX-XXXX). */
export function generateVerificationCode(): string {
  const bytes = crypto.randomBytes(10);
  let bits = 0n;
  for (const b of bytes) bits = (bits << 8n) | BigInt(b);
  let out = '';
  for (let i = CODE_CHARS - 1; i >= 0; i--) out += CROCKFORD[Number((bits >> BigInt(i * 5)) & 31n)];
  return out.match(/.{4}/g)!.join('-');
}

/**
 * Normaliza lo que teclea una persona: mayúsculas, sin espacios ni guiones, y las confusiones habituales
 * de Crockford (O→0, I/L→1). Devuelve el CSV con guiones o null si no puede ser un CSV.
 */
export function normalizeVerificationCode(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 64) return null;
  const compact = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (compact.length !== CODE_CHARS || [...compact].some(c => !CROCKFORD.includes(c))) return null;
  return compact.match(/.{4}/g)!.join('-');
}

let warnedInvalidBase = false;

/**
 * URL que se imprime como QR: VERIFY_BASE_URL (si la verificación se publica por otro nombre, p. ej. un
 * proxy externo) o PUBLIC_BASE_URL. Sin ninguna válida, null: el PDF lleva el CSV sin QR.
 */
export function verificationUrl(code: string, env?: NodeJS.ProcessEnv): string | null {
  const cfg = env ? configFrom(env) : config;
  const configured = (cfg.verifyBaseUrl || cfg.publicBaseUrl || '').trim().replace(/\/+$/, '');
  if (!configured) return null;
  if (!isSafeBaseUrl(configured)) {
    if (!warnedInvalidBase) {
      logger.warn('[Verificación] VERIFY_BASE_URL/PUBLIC_BASE_URL no es válida (http(s)://host[:puerto]): los PDF se sellan con el CSV pero sin QR.');
      warnedInvalidBase = true;
    }
    return null;
  }
  return `${configured}/verificar?csv=${code}`;
}

export interface SealInfo {
  subject: string;
  issuer: string;
  serial: string | null;
  notBefore: string | null;
  notAfter: string | null;
  selfSigned: boolean;
  /** SEC-9: sellado con el certificado autofirmado de pruebas del motor (ENGINE_DEV_CERT): sin validez legal. */
  testCertificate: boolean;
}

/**
 * Ruta de la marca de los documentos sellados con el certificado de pruebas en `Document.sealJson` (jsonb):
 * `{"certificate":{"testCertificate":true,…},…}`. Se consulta con `{ path, equals: true }`.
 */
export const TEST_CERTIFICATE_SEAL_PATH = ['certificate', 'testCertificate'];

/** Cabecera X-Seal-Info del motor (Base64 de un JSON). Tolerante: null si falta o no es válida. */
export function parseSealInfo(header: string | null): SealInfo | null {
  if (!header) return null;
  try {
    const raw: unknown = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
    if (!raw || typeof raw !== 'object') return null;
    const o = raw as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' && v.length <= 1000 ? v : null);
    if (!str(o.subject) || !str(o.issuer)) return null;
    return {
      subject: str(o.subject)!,
      issuer: str(o.issuer)!,
      serial: str(o.serial),
      notBefore: str(o.notBefore),
      notAfter: str(o.notAfter),
      selfSigned: o.selfSigned === true,
      testCertificate: o.testCertificate === true,
    };
  } catch {
    return null;
  }
}

export type VerificationStatus = 'VALID' | 'PURGED';

export interface PublicVerification {
  csv: string;
  status: VerificationStatus;
  /** B4: sentido de la decisión del interesado. */
  consent: 'GRANTED' | 'REJECTED';
  /** B5: el consentimiento de este documento se revocó (su PDF no cambia). */
  revocation: { revokedAt: string; csv: string | null } | null;
  /** B5: este documento es la revocación de otro. */
  revokes: { csv: string | null } | null;
  department: string;
  template: string | null;
  signedAt: string | null;
  /** Huella del PDF tal como se guardó al firmar: el navegador la compara con el archivo del usuario. */
  signedPdfSha256: string | null;
  /** E5: huellas de versiones anteriores del mismo PDF (antes de renovar el sello de archivo): también son copias válidas. */
  previousPdfSha256s: string[];
  /** E5: nivel PAdES (B-B, B-T, B-LTA) y caducidad del sello de archivo vigente. */
  padesLevel: string | null;
  archiveExpiresAt: string | null;
  /** ADR-0017: sello de tiempo posterior (el documento se selló sin TSA): prueba que existía en esa fecha, no la hora de la firma. */
  lateTimestampAt: string | null;
  seal: (SealInfo & { timestamp: TimestampStatus | null }) | null;
  signers: Array<{ order: number; role: string; roleLabel: string; status: string; required: boolean; evidenceLevel: string | null }>;
}

/** E5: lista JSON de huellas SHA-256 (hex). Ignora lo que no tenga ese formato. */
export function parseHashList(raw: unknown): string[] {
  const list = decodeJson(raw);
  return Array.isArray(list) ? list.filter((h): h is string => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h)) : [];
}

function parseSealJson(raw: unknown): PublicVerification['seal'] {
  if (!raw) return null;
  try {
    const o = decodeJson(raw) as Record<string, unknown>;
    if (!o || typeof o !== 'object') return null;
    const timestamp = ['STAMPED', 'UNAVAILABLE', 'DISABLED'].includes(o.timestamp as string) ? (o.timestamp as TimestampStatus) : null;
    const info = o.certificate && typeof o.certificate === 'object' ? (o.certificate as SealInfo) : null;
    if (!info) return { subject: '', issuer: '', serial: null, notBefore: null, notAfter: null, selfSigned: false, testCertificate: false, timestamp };
    // Documentos sellados antes de SEC-9: sin el campo, no se sabe; se informa como false
    return { ...info, testCertificate: info.testCertificate === true, timestamp };
  } catch {
    return null;
  }
}

/**
 * Datos públicos de un documento por su CSV. null si no existe o no está firmado (la respuesta es la misma
 * en ambos casos: no se revela si un código existe en otro estado).
 */
async function findPublicVerificationUnscoped(code: string): Promise<PublicVerification | null> {
  const doc = await prisma.document.findUnique({
    where: { verificationCode: code },
    select: {
      status: true,
      filename: true,
      signedAt: true,
      signedPdfSha256: true,
      previousPdfSha256s: true,
      padesLevel: true,
      archiveExpiresAt: true,
      lateTimestampAt: true,
      sealJson: true,
      consentDecision: true,
      revokedAt: true,
      revokedByDocumentId: true,
      revokesDocumentId: true,
      template: { select: { name: true } },
      tenant: { select: { name: true } },
      signatureSlots: {
        select: { order: true, role: true, status: true, required: true, evidenceLevel: true },
        orderBy: { order: 'asc' },
      },
    },
  });
  if (!doc || doc.status !== DOCUMENT_STATUS.COMPLETED) return null;
  // B5: CSV del documento enlazado (revocación ↔ original), sin más datos
  const linkedCsv = async (id: string | null) => id
    ? (await prisma.document.findUnique({ where: { id }, select: { verificationCode: true } }))?.verificationCode ?? null
    : null;

  return {
    csv: code,
    status: doc.filename === PURGED_FILENAME ? 'PURGED' : 'VALID',
    consent: doc.consentDecision === 'REJECTED' ? 'REJECTED' : 'GRANTED',
    revocation: doc.revokedAt ? { revokedAt: doc.revokedAt.toISOString(), csv: await linkedCsv(doc.revokedByDocumentId) } : null,
    revokes: doc.revokesDocumentId ? { csv: await linkedCsv(doc.revokesDocumentId) } : null,
    department: doc.tenant.name,
    template: doc.template?.name ?? null,
    signedAt: doc.signedAt?.toISOString() ?? null,
    signedPdfSha256: doc.signedPdfSha256,
    previousPdfSha256s: parseHashList(doc.previousPdfSha256s),
    padesLevel: doc.padesLevel,
    archiveExpiresAt: doc.archiveExpiresAt?.toISOString() ?? null,
    lateTimestampAt: doc.lateTimestampAt?.toISOString() ?? null,
    seal: parseSealJson(doc.sealJson),
    signers: doc.signatureSlots.map(s => ({
      order: s.order,
      role: s.role,
      roleLabel: SIGNER_ROLE_LABEL[s.role as keyof typeof SIGNER_ROLE_LABEL] ?? s.role,
      status: s.status,
      required: s.required,
      evidenceLevel: s.evidenceLevel,
    })),
  };
}

/** Verificación pública por CSV: busca en todos los departamentos (ADR-0011), con el rol app_superadmin. */
export const findPublicVerification: typeof findPublicVerificationUnscoped = (...args) => runAsSystem('verificación pública por CSV', () => findPublicVerificationUnscoped(...args));
