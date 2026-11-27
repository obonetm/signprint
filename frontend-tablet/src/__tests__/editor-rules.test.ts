import { describe, expect, it, vi } from 'vitest';
import {
  allRequiredSigned, blockingShortfallError, canConfirmWith, computeSlotSigned, editorSlots, evidenceShortfalls,
  FALLBACK_FIELD, fieldsOfRole, hasMissingIdentity, isLockedByRejection, ownValueFields, parseTemplateElements,
  signersToIdentify, slotsSignatureError, turnSignatureError, withRejectionReason, type RuleField,
} from '../features/signatures/editorRules';
import type { SignerIdentity, SlotDef } from '../features/signatures/signers';
import type { Rejection } from '../features/signatures/consent';

/** Reglas del editor de firma extraídas de useDocumentEditor (AUDITORIA.md §7, fase 10c). */

const signedSet = (...ids: string[]) => (id: string) => ids.includes(id);

const fields: RuleField[] = [
  { id: 'f1', type: 'firma', signerRole: 'PATIENT' },
  { id: 'f2', type: 'firma', signerRole: 'PATIENT' },
  { id: 'w1', type: 'firma', signerRole: 'WITNESS', signerOptional: true },
  { id: 'p1', type: 'firma', signerRole: 'PROFESSIONAL' },
  { id: 'acepto', type: 'checkbox', filledBy: 'PATIENT' },
  { id: 'notas', type: 'texto' },
];
const slots = editorSlots(fields, true);

const identity = (role: SignerIdentity['role'], name = 'Ana Pérez'): SignerIdentity =>
  ({ role, name, idType: 'NINGUNO', idNumber: '', method: 'CONOCIDO', relation: '' });

describe('plantilla y firmantes', () => {
  it('lee el esquema de la plantilla; si está corrupto, ninguno', () => {
    expect(parseTemplateElements('[{"id":"a"}]')).toEqual([{ id: 'a' }]);
    expect(parseTemplateElements(undefined)).toEqual([]);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(parseTemplateElements('{no json')).toEqual([]);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it('sin plantilla firma el paciente en la firma libre; plantilla sin firmas: nadie firma', () => {
    expect(editorSlots([], false)).toEqual([{ order: 1, role: 'PATIENT', fieldIds: [FALLBACK_FIELD], required: true }]);
    expect(editorSlots([{ id: 't', type: 'texto' }], true)).toEqual([]);
  });

  it('agrupa los campos por firmante', () => {
    expect(slots.map(s => [s.role, s.fieldIds, s.required])).toEqual([
      ['PATIENT', ['f1', 'f2'], true],
      ['WITNESS', ['w1'], false],
      ['PROFESSIONAL', ['p1'], true],
    ]);
    expect(fieldsOfRole(slots, 'WITNESS')).toEqual(['w1']);
    expect(fieldsOfRole(slots, 'INTERPRETER')).toEqual([]);
  });

  it('campos de valor de cada persona y bloqueo tras la negativa', () => {
    expect(ownValueFields(fields, 'PATIENT').map(f => f.id)).toEqual(['acepto']);
    expect(ownValueFields(fields, 'PROFESSIONAL').map(f => f.id)).toEqual(['notas']);
    const rejection: Rejection = { role: 'PATIENT', reason: '', willSign: false };
    expect(isLockedByRejection(fields[4], rejection)).toBe(true);
    expect(isLockedByRejection(fields[0], rejection)).toBe(false); // la firma de su negativa sigue disponible
    expect(isLockedByRejection(fields[4], null)).toBe(false);
  });
});

describe('estado de las firmas', () => {
  it('firmantes completos y firmas obligatorias', () => {
    expect(computeSlotSigned(slots, signedSet('f1', 'f2'))).toEqual({ PATIENT: true, WITNESS: false, PROFESSIONAL: false });
    expect(allRequiredSigned(slots, signedSet('f1', 'f2', 'p1'))).toBe(true); // el testigo es opcional
    expect(allRequiredSigned(slots, signedSet('f1', 'p1'))).toBe(false);
  });

  it('«He terminado» exige todas las firmas de quien tiene la tablet', () => {
    expect(turnSignatureError('PATIENT', ['f1', 'f2'], signedSet('f1'))).toBe('Falta alguna de sus firmas: firme en todos los recuadros con su nombre.');
    expect(turnSignatureError('WITNESS', ['w1'], signedSet())).toBe('Falta la firma de testigo.');
    expect(turnSignatureError('PATIENT', [], signedSet())).toBeNull();
    expect(turnSignatureError('PATIENT', ['f1', 'f2'], signedSet('f1', 'f2'))).toBeNull();
  });

  it('antes de enviar: cada firmante todo o, si es opcional, nada', () => {
    expect(slotsSignatureError(slots, signedSet('p1'), null)).toBe('Falta la firma de: Paciente. Entréguele la tablet.');
    expect(slotsSignatureError(slots, signedSet('f1', 'f2'), null)).toBe('Falta la firma de: Profesional responsable.');
    expect(slotsSignatureError(slots, signedSet('f1', 'p1'), null)).toBe('La firma de Paciente está incompleta: firme todos sus campos.');
    expect(slotsSignatureError(slots, signedSet('f1', 'f2', 'p1'), null)).toBeNull();
  });

  it('con la negativa solo es obligatoria la firma del profesional', () => {
    const rejection: Rejection = { role: 'PATIENT', reason: 'No', willSign: false };
    expect(slotsSignatureError(slots, signedSet('p1'), rejection)).toBeNull();
    expect(slotsSignatureError(slots, signedSet(), rejection)).toBe('Falta la firma de: Profesional responsable.');
    const slotSigned = computeSlotSigned(slots, signedSet('p1'));
    expect(canConfirmWith(rejection, slots, slotSigned, false)).toBe(true);
    expect(canConfirmWith(null, slots, slotSigned, false)).toBe(false);
    expect(canConfirmWith(null, slots, slotSigned, true)).toBe(true);
  });
});

describe('identificación y negativa', () => {
  const byRole = (role: string): SlotDef => slots.find(s => s.role === role) as SlotDef;

  it('se identifica a quien ha firmado y a quien deniega, nunca al profesional', () => {
    const signed = [byRole('WITNESS'), byRole('PROFESSIONAL')];
    expect(signersToIdentify(slots, signed, null).map(s => s.role)).toEqual(['WITNESS']);
    const rejection: Rejection = { role: 'PATIENT', reason: '', willSign: false };
    expect(signersToIdentify(slots, signed, rejection).map(s => s.role)).toEqual(['PATIENT', 'WITNESS']);
  });

  it('falta identidad si no está o no es válida', () => {
    const toIdentify = [byRole('PATIENT')];
    expect(hasMissingIdentity(toIdentify, [])).toBe(true);
    expect(hasMissingIdentity(toIdentify, [identity('PATIENT', 'A')])).toBe(true);
    expect(hasMissingIdentity(toIdentify, [identity('PATIENT')])).toBe(false);
    expect(hasMissingIdentity([], [])).toBe(false);
  });

  it('el motivo escrito por el profesional sustituye al de la negativa', () => {
    const rejection: Rejection = { role: 'PATIENT', reason: '', willSign: false };
    expect(withRejectionReason(rejection, undefined)).toBe(rejection);
    expect(withRejectionReason(rejection, 'No quiere operarse')).toEqual({ ...rejection, reason: 'No quiere operarse' });
    expect(withRejectionReason(null, 'x')).toBeNull();
  });
});

describe('nivel de evidencia (A3)', () => {
  it('una firma sin captura no llega al mínimo exigido', () => {
    const withPolicy: RuleField[] = [
      { id: 'f1', type: 'firma', minEvidenceLevel: 'N2' },
      { id: 'f2', type: 'firma', minEvidenceLevel: 'N2', allowEvidenceOverride: true },
      { id: 'f3', type: 'firma' },
    ];
    const shortfalls = evidenceShortfalls(withPolicy, signedSet('f1', 'f2', 'f3'), []);
    expect(shortfalls).toEqual([
      { field: 1, level: null, required: 'N2', allowOverride: false },
      { field: 2, level: null, required: 'N2', allowOverride: true },
    ]);
    // Solo cuentan las firmas hechas: la posición es entre las firmadas
    expect(evidenceShortfalls(withPolicy, signedSet('f2'), [])).toEqual([{ field: 1, level: null, required: 'N2', allowOverride: true }]);
    expect(blockingShortfallError(shortfalls[0])).toMatch(/^La firma 1 exige N2: .+\. Borre y vuelva a firmar\.$/);
  });
});
