import { deriveSlots, identityError, SIGNER_ROLE_LABEL, type DocSignerRole, type SignerIdentity, type SlotDef } from './signers';
import { isSignatureType } from './fields';
import { fieldOwner, type OwnedField } from './handoff';
import type { Rejection } from './consent';
import { findShortfalls, LEVEL_HINT, summarizeEvidence, type EvidenceShortfall, type FieldEvidencePolicy } from './biometrics/evidence';
import type { FieldCapture } from './biometrics/capture';

/**
 * Reglas del editor de firma sin estado de React: qué firmantes hay, qué falta para terminar
 * un turno o para enviar, y qué firmas no llegan al nivel de evidencia. Las usa useDocumentEditor.
 */

/** Campo de la firma libre (documento sin plantilla). */
export const FALLBACK_FIELD = 'fallback';
export const FALLBACK_DEF: OwnedField = { id: FALLBACK_FIELD, type: 'firma', signerRole: 'PATIENT' };

/** ¿Está firmado el campo? (lo responde el lienzo de cada campo) */
export type IsFieldSigned = (fieldId: string) => boolean;

/** Campo de la plantilla tal como lo usan estas reglas. */
export type RuleField = OwnedField & FieldEvidencePolicy & { signerOptional?: boolean };

/** Elementos de la plantilla; con un esquema corrupto, ninguno (como un documento sin plantilla). */
export function parseTemplateElements<T>(schemaJson: string | null | undefined): T[] {
  if (schemaJson) {
    try {
      return JSON.parse(schemaJson) as T[];
    } catch (e) {
      console.error('Error parsing template schema:', e);
    }
  }
  return [];
}

/** B1: firmantes de la plantilla (sin firmas en la plantilla: el paciente en la firma libre). */
export function editorSlots(templateElements: RuleField[], hasTemplate: boolean): SlotDef[] {
  const derived = deriveSlots(templateElements);
  if (derived.length === 1 && derived[0].fieldIds.length === 0) {
    // Plantilla sin campos de firma (solo texto/casillas): nadie firma. Sin plantilla: firma libre del paciente.
    return hasTemplate ? [] : [{ ...derived[0], fieldIds: [FALLBACK_FIELD] }];
  }
  return derived;
}

export const fieldsOfRole = (slots: SlotDef[], role: DocSignerRole): string[] => slots.find(s => s.role === role)?.fieldIds ?? [];

/** Campos de valor (no de firma) que rellena una persona. */
export const ownValueFields = <T extends OwnedField>(templateElements: T[], role: DocSignerRole): T[] =>
  templateElements.filter(el => !isSignatureType(el.type) && fieldOwner(el) === role);

/** B4: tras denegar, los campos de valor de quien deniega (p. ej. «Acepto») quedan bloqueados. */
export const isLockedByRejection = (el: OwnedField, rejection: Rejection | null): boolean =>
  !!rejection && !isSignatureType(el.type) && fieldOwner(el) === rejection.role;

/** Firmantes con todos sus campos firmados. */
export function computeSlotSigned(slots: SlotDef[], isSigned: IsFieldSigned): Partial<Record<DocSignerRole, boolean>> {
  const out: Partial<Record<DocSignerRole, boolean>> = {};
  for (const s of slots) out[s.role] = s.fieldIds.length > 0 && s.fieldIds.every(isSigned);
  return out;
}

/** Todos los firmantes OBLIGATORIOS han firmado todos sus campos. */
export const allRequiredSigned = (slots: SlotDef[], isSigned: IsFieldSigned): boolean =>
  slots.filter(s => s.required).every(s => s.fieldIds.every(isSigned));

/** «He terminado»: falta alguna firma de quien tiene la tablet. */
export function turnSignatureError(role: DocSignerRole, ids: string[], isSigned: IsFieldSigned): string | null {
  if (ids.length === 0 || ids.every(isSigned)) return null;
  return ids.length > 1 ? 'Falta alguna de sus firmas: firme en todos los recuadros con su nombre.' : `Falta la firma de ${SIGNER_ROLE_LABEL[role].toLowerCase()}.`;
}

/** B1: cada firmante firma todos sus campos o, si es opcional, ninguno. */
export function slotsSignatureError(slots: SlotDef[], isSigned: IsFieldSigned, rejection: Rejection | null): string | null {
  for (const slot of slots) {
    const signed = slot.fieldIds.filter(isSigned).length;
    const label = SIGNER_ROLE_LABEL[slot.role];
    // B4: con la negativa solo sigue siendo obligatoria la firma del profesional
    if (signed === 0 && slot.required && !(rejection && slot.role !== 'PROFESSIONAL')) {
      return slot.role === 'PROFESSIONAL' ? `Falta la firma de: ${label}.` : `Falta la firma de: ${label}. Entréguele la tablet.`;
    }
    if (signed > 0 && signed < slot.fieldIds.length) {
      return `La firma de ${label} está incompleta: firme todos sus campos.`;
    }
  }
  return null;
}

/** B1: firmantes que hay que identificar (el profesional es el de la sesión). B4: quien deniega, aunque no firme. */
export const signersToIdentify = (slots: SlotDef[], signedSlots: SlotDef[], rejection: Rejection | null): SlotDef[] =>
  slots.filter(s => s.role !== 'PROFESSIONAL' && (signedSlots.includes(s) || s.role === rejection?.role));

export const hasMissingIdentity = (toIdentify: SlotDef[], identities: SignerIdentity[]): boolean =>
  toIdentify.some(s => {
    const identity = identities.find(i => i.role === s.role);
    return !identity || identityError(identity) !== null;
  });

/** B4: la negativa con el motivo que acaba de escribir el profesional (si lo ha escrito). */
export const withRejectionReason = (rejection: Rejection | null, reason: string | undefined): Rejection | null =>
  (rejection && reason !== undefined ? { ...rejection, reason } : rejection);

/** A3: firmas que no llegan al nivel mínimo de la plantilla. */
export function evidenceShortfalls(
  templateElements: RuleField[],
  isSigned: IsFieldSigned,
  captures: Array<{ fieldId: string; capture: FieldCapture }>,
): EvidenceShortfall[] {
  const signedFields = templateElements.filter(el => isSignatureType(el.type) && isSigned(el.id));
  const summaries = signedFields.map(el => {
    const capture = captures.find(c => c.fieldId === el.id)?.capture;
    return capture ? summarizeEvidence(capture) : null;
  });
  return findShortfalls(signedFields, summaries);
}

export const blockingShortfallError = (s: EvidenceShortfall): string =>
  `La firma ${s.field} exige ${s.required}: ${LEVEL_HINT[s.required]}. Borre y vuelva a firmar.`;

/** Profesional: se puede enviar si están todas las firmas obligatorias o, con la negativa, las suyas. */
export const canConfirmWith = (
  rejection: Rejection | null,
  slots: SlotDef[],
  slotSigned: Partial<Record<DocSignerRole, boolean>>,
  hasSigned: boolean,
): boolean => (rejection
  ? slots.filter(s => s.role === 'PROFESSIONAL' && s.required).every(s => slotSigned[s.role] === true)
  : hasSigned);
