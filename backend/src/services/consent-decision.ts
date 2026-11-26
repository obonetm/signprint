import { AppError } from '../errors';
import { isDocSignerRole, SIGNER_ROLE_LABEL, type DocSignerRole, type ResolvedSlot } from './signer-slots';

/**
 * Denegación del consentimiento (plan de evolución, tarea B4; Ley 41/2002, art. 8 y 2.4).
 *
 * El paciente (o su representante) puede no dar su consentimiento. La negativa también se documenta: el
 * PDF se sella igualmente, con la marca «CONSENTIMIENTO DENEGADO» en cada página y el motivo en la hoja de
 * evidencias. Dos casos:
 *  - firma la negativa: firma en sus campos como siempre; el motivo es opcional;
 *  - no quiere firmar nada (negativa verbal): el profesional la registra con un motivo de al menos
 *    REJECTION_REASON_MIN caracteres y su propia firma/sesión.
 * Con la negativa, los demás firmantes (testigo, intérprete…) y los campos obligatorios dejan de ser
 * exigibles: no se puede obligar a marcar «Acepto». El profesional sigue firmando si la plantilla lo pide.
 */

export const CONSENT_REJECTED = 'REJECTED';
/** Quién puede denegar: quien consiente (el paciente o su representante legal). */
export const REJECTING_ROLES: readonly DocSignerRole[] = ['PATIENT', 'REPRESENTATIVE'];
export const REJECTION_REASON_MAX = 500;
export const REJECTION_REASON_MIN = 10;

export interface ConsentDecisionInput {
  decision: typeof CONSENT_REJECTED;
  role: DocSignerRole;
  reason: string;
}

export interface ConsentDecision extends ConsentDecisionInput {
  roleLabel: string;
  /** Firmó sus campos para dejar constancia de la negativa. */
  signedByRejecter: boolean;
}

const invalid = (message: string) => new AppError(message, 422, 'CONSENT_DECISION_INVALID');

/** null = consentimiento otorgado (o tablet anterior a B4). */
export function parseConsentDecision(raw: unknown): ConsentDecisionInput | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw invalid('La decisión sobre el consentimiento no es válida.');
  const o = raw as Record<string, unknown>;
  if (o.decision !== CONSENT_REJECTED) throw invalid('La decisión sobre el consentimiento no es válida.');
  if (!isDocSignerRole(o.role) || !REJECTING_ROLES.includes(o.role)) {
    throw invalid('Solo el paciente o su representante legal pueden denegar el consentimiento.');
  }
  if (o.reason !== undefined && o.reason !== null && typeof o.reason !== 'string') throw invalid('El motivo de la negativa no es válido.');
  // eslint-disable-next-line no-control-regex -- se quitan a propósito los caracteres de control
  const reason = (typeof o.reason === 'string' ? o.reason : '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/[ \t]+/g, ' ').trim();
  if (reason.length > REJECTION_REASON_MAX) throw invalid(`El motivo admite como mucho ${REJECTION_REASON_MAX} caracteres.`);
  return { decision: CONSENT_REJECTED, role: o.role, reason };
}

/** Cruza la negativa con los firmantes resueltos: quien deniega debe ser firmante del documento. */
export function finalizeConsentDecision(input: ConsentDecisionInput, slots: ResolvedSlot[]): ConsentDecision {
  const slot = slots.find(s => s.role === input.role);
  const label = SIGNER_ROLE_LABEL[input.role];
  if (!slot) throw invalid(`Este documento no tiene firma de ${label.toLowerCase()}: no puede denegar el consentimiento.`);
  const signedByRejecter = slot.status === 'SIGNED';
  if (!signedByRejecter && input.reason.length < REJECTION_REASON_MIN) {
    throw new AppError(
      `${label} no ha firmado la negativa: indique el motivo (al menos ${REJECTION_REASON_MIN} caracteres) para dejar constancia.`,
      422,
      'REJECTION_REASON_REQUIRED'
    );
  }
  return { ...input, roleLabel: label, signedByRejecter };
}

/** Texto para la auditoría: sin el motivo (puede contener datos de salud o creencias; va en la hoja de evidencias). */
export function consentAuditText(decision: ConsentDecision | null): string {
  if (!decision) return '';
  return `CONSENTIMIENTO DENEGADO por ${decision.roleLabel.toLowerCase()} (${decision.signedByRejecter ? 'firmó la negativa' : 'negativa verbal registrada por el profesional'}; motivo en la hoja de evidencias).`;
}
