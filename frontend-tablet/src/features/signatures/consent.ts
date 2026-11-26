// ============================================================================
// Denegación del consentimiento (plan de evolución, B4)
// ============================================================================
// Espejo de backend/src/services/consent-decision.ts. El paciente (o su representante)
// puede no dar su consentimiento: firma su negativa o no firma nada (negativa verbal, que
// registra el profesional con un motivo). El documento se sella igualmente con la marca
// «CONSENTIMIENTO DENEGADO».
// ============================================================================

import type { DocSignerRole } from './signers';

export const REJECTING_ROLES: readonly DocSignerRole[] = ['PATIENT', 'REPRESENTATIVE'];
export const canReject = (role: DocSignerRole): boolean => REJECTING_ROLES.includes(role);
export const REJECTION_REASON_MAX = 500;
/** Sin la firma de quien deniega, el motivo es obligatorio (lo escribe el profesional). */
export const REJECTION_REASON_MIN = 10;

export interface Rejection {
  role: DocSignerRole;
  reason: string;
  /** Firmará para dejar constancia de su negativa (false: negativa verbal). */
  willSign: boolean;
}

/** ¿Hace falta que el profesional escriba (o complete) el motivo antes de enviar? */
export const needsVerbalReason = (rejection: Rejection, rejecterSigned: boolean): boolean =>
  !rejecterSigned && rejection.reason.trim().length < REJECTION_REASON_MIN;

/** Cuerpo para el servidor (`consentDecision`). */
export const toConsentPayload = (rejection: Rejection) => ({ decision: 'REJECTED' as const, role: rejection.role, reason: rejection.reason.trim() });
