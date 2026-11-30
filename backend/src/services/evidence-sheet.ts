import prisma from '../lib/prisma';
import { isProfessionalCategory, PROFESSIONAL_CATEGORY_LABEL } from '../constants';
import type { SignatureElement } from '../types/signature';
import type { EvidenceDecision } from './evidence-policy';
import { sha256Hex } from './biometric-binding';
import { PRIVACY_NOTICE_SETTING } from './settings-security';
import { maskId, SIGNER_ROLE_LABEL, type DocSignerRole, type ResolvedSlot } from './signer-slots';
import type { HandoffRecord } from './handoff';
import type { ConsentDecision } from './consent-decision';

export interface RevocationTarget {
  documentId: string;
  csv: string | null;
  template: string | null;
  signedAt: string | null;
  signedPdfSha256: string | null;
}

/**
 * Registro de evidencias de una firma (funcionalidad A4).
 *
 * El backend lo construye ANTES de sellar y el motor PDF:
 *  - lo muestra como página final («Hoja de evidencias de firma»),
 *  - lo incrusta como adjunto `evidence.json` (legible por máquina),
 * ambos dentro del PDF que después cubre el sello PAdES: cualquier cambio invalida la firma.
 *
 * Sin datos del paciente (B6/M9): solo identificadores técnicos, hashes y el profesional responsable.
 * El sello de tiempo de la TSA no puede ir aquí (se obtiene al sellar): está en la propia firma PAdES y
 * su estado queda en la auditoría junto con el SHA-256 del PDF firmado.
 */

export const EVIDENCE_FORMAT = 'clinicsign-evidence';
export const EVIDENCE_VERSION = 1;

export type BiometricBindingStatus = 'bound' | 'none';

export interface EvidenceRecord {
  format: typeof EVIDENCE_FORMAT;
  version: typeof EVIDENCE_VERSION;
  document: {
    id: string;
    originalSha256: string;
    department: string;
    template: string | null;
    originPc: string;
  };
  /** Hora del servidor (UTC) al generar el documento firmado. La política de TSA la añade TsaService al enviarlo. */
  serverTime: string;
  /** ADR-0018: category es la etiqueta (Médico, Enfermero, Administrativo) que imprime la hoja. */
  professional: { operatorId: string; name: string | null; role: string | null; category?: string | null };
  tablet: string;
  /** Una entrada por imagen de firma, en el orden del documento. */
  fields: Array<EvidenceDecision['fields'][number] & { page: number; imageSha256: string }>;
  override: EvidenceDecision['override'];
  biometric: { status: BiometricBindingStatus; envelopeSha256: string | null; keyId: string | null };
  /** Último eslabón de la cadena de auditoría del departamento antes de firmar (ancla temporal). */
  auditChain: { seq: number; hash: string } | null;
  /**
   * Información al interesado (RGPD art. 13): texto vigente al firmar y si la tablet confirmó haber mostrado
   * ese mismo texto (compara el SHA-256 que envía con el del vigente).
   */
  privacyNotice: { text: string | null; sha256: string | null; shownOnTablet: 'match' | 'different' | 'not-reported' };
  /**
   * B1: firmantes por rol y cómo se les identificó. El número de documento va ENMASCARADO (4 últimos
   * caracteres): el completo queda solo en la BD (SignatureSlot), protegido y sujeto a la purga.
   */
  signers: Array<{
    order: number;
    role: string;
    roleLabel: string;
    status: 'SIGNED' | 'NOT_SIGNED';
    required: boolean;
    fields: number[];
    name: string | null;
    idType: string | null;
    idNumberMasked: string | null;
    method: string | null;
    relation: string | null;
    operatorId: string | null;
    evidenceLevel: string | null;
    /** B3: su turno con la tablet bloqueada (null: firmó sin traspaso registrado; ausente: el profesional). */
    handoff?: Omit<HandoffRecord, 'role'> | null;
  }>;
  /** B3: la plantilla exigía leer el documento completo antes de firmar. */
  fullReadRequired?: boolean;
  /** B4: consentimiento denegado (el motor marca cada página «CONSENTIMIENTO DENEGADO»). Ausente = otorgado. */
  consent?: ConsentDecision;
  /** B5: este documento revoca el consentimiento de otro. */
  revokes?: RevocationTarget;
  /** A6: Código Seguro de Verificación (también en el pie de cada página) y URL de /verificar, si está configurada. */
  verification?: { code: string; url: string | null };
  /**
   * T-07.3/T-07.4: hora que declaró la tablet al firmar y desfase medido respecto al servidor en su última conexión;
   * `offline`: la firma se guardó sin conexión y llegó después. La hora legal es la del sello de tiempo, no esta.
   */
  deviceClock?: { declaredTime: string | null; clockSkewMs: number | null; offline: boolean };
}

const HEX64 = /^[0-9a-f]{64}$/;

const stripRole = (h: HandoffRecord | null): Omit<HandoffRecord, 'role'> | null => {
  if (!h) return null;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- se quita el rol: ya lo lleva el firmante
  const { role, ...rest } = h;
  return rest;
};

export interface EvidenceInput {
  documentId: string;
  tenantId: string;
  originPc: string;
  templateName: string | null;
  originalSha256: string;
  operatorId: string;
  tabletId: string;
  elements: SignatureElement[];
  signatureSha256: string[];
  decision: EvidenceDecision;
  biometric: EvidenceRecord['biometric'];
  /** SHA-256 del texto informativo que la tablet dice haber mostrado (sin validar: se valida aquí). */
  shownPrivacyNoticeSha256?: unknown;
  /** B1: firmantes resueltos (resolveSigners). */
  signers?: ResolvedSlot[];
  /** A6: CSV del documento */
  verification?: { code: string; url: string | null };
  /** B3: traspaso de cada firmante distinto del profesional (applyHandoffPolicy) */
  handoffs?: Map<DocSignerRole, HandoffRecord | null>;
  fullReadRequired?: boolean;
  /** B4: negativa del paciente o su representante */
  consent?: ConsentDecision | null;
  /** B5: documento cuyo consentimiento revoca */
  revokes?: RevocationTarget | null;
  /** T-07.3/T-07.4: hora declarada por la tablet (parseClientContext) */
  deviceClock?: EvidenceRecord['deviceClock'];
  now?: Date;
}

export async function buildEvidenceRecord(input: EvidenceInput): Promise<EvidenceRecord> {
  const [tenant, user, lastLink, notice] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: input.tenantId }, select: { name: true } }),
    prisma.user.findFirst({ where: { tenantId: input.tenantId, operatorId: input.operatorId }, select: { name: true, role: true, category: true } }),
    prisma.auditLog.findFirst({
      where: { tenantId: input.tenantId, chainSeq: { not: null }, hash: { not: null } },
      orderBy: { chainSeq: 'desc' },
      select: { chainSeq: true, hash: true },
    }),
    prisma.setting.findUnique({ where: { tenantId_key: { tenantId: input.tenantId, key: PRIVACY_NOTICE_SETTING } }, select: { value: true } }),
  ]);

  const noticeText = notice?.value.trim() ? notice.value : null;
  const noticeSha = noticeText ? sha256Hex(noticeText) : null;
  const shown = typeof input.shownPrivacyNoticeSha256 === 'string' && HEX64.test(input.shownPrivacyNoticeSha256)
    ? input.shownPrivacyNoticeSha256
    : null;

  const signatureElements = input.elements.filter(el => el.tipo === 'firma');
  return {
    format: EVIDENCE_FORMAT,
    version: EVIDENCE_VERSION,
    document: {
      id: input.documentId,
      originalSha256: input.originalSha256,
      department: tenant?.name ?? input.tenantId,
      template: input.templateName,
      originPc: input.originPc,
    },
    serverTime: (input.now ?? new Date()).toISOString(),
    professional: {
      operatorId: input.operatorId, name: user?.name ?? null, role: user?.role ?? null,
      category: isProfessionalCategory(user?.category) ? PROFESSIONAL_CATEGORY_LABEL[user.category] : null,
    },
    tablet: input.tabletId,
    fields: input.decision.fields.map((f, i) => ({
      ...f,
      page: signatureElements[i]?.pagina ?? 1,
      imageSha256: input.signatureSha256[i] ?? '',
    })),
    override: input.decision.override,
    biometric: input.biometric,
    auditChain: lastLink?.chainSeq != null && lastLink.hash ? { seq: lastLink.chainSeq, hash: lastLink.hash } : null,
    privacyNotice: {
      text: noticeText,
      sha256: noticeSha,
      shownOnTablet: shown === null ? 'not-reported' : shown === noticeSha ? 'match' : 'different',
    },
    signers: (input.signers ?? []).map(s => ({
      order: s.order,
      role: s.role,
      // El profesional se identifica por su sesión: su nombre sale de la tabla de usuarios
      roleLabel: SIGNER_ROLE_LABEL[s.role],
      status: s.status,
      required: s.required,
      fields: s.fieldNumbers,
      name: s.role === 'PROFESSIONAL' ? (user?.name ?? null) : (s.identity?.name ?? null),
      idType: s.identity?.idType ?? null,
      idNumberMasked: maskId(s.identity?.idNumber ?? null),
      method: s.role === 'PROFESSIONAL' && s.status === 'SIGNED' ? 'SESION' : (s.identity?.method ?? null),
      relation: s.identity?.relation ?? null,
      operatorId: s.operatorId,
      evidenceLevel: s.evidenceLevel,
      ...(input.handoffs?.has(s.role) ? { handoff: stripRole(input.handoffs.get(s.role) ?? null) } : {}),
    })),
    ...(input.handoffs ? { fullReadRequired: input.fullReadRequired === true } : {}),
    ...(input.verification ? { verification: input.verification } : {}),
    ...(input.consent ? { consent: input.consent } : {}),
    ...(input.revokes ? { revokes: input.revokes } : {}),
    ...(input.deviceClock ? { deviceClock: input.deviceClock } : {}),
  };
}
