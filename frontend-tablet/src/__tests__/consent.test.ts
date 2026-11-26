import { describe, expect, it } from 'vitest';
import { canReject, needsVerbalReason, toConsentPayload } from '../features/signatures/consent';

/** B4: denegación del consentimiento (espejo de backend/src/services/consent-decision.ts). */
describe('denegación del consentimiento', () => {
  it('solo deniega quien consiente: el paciente o su representante', () => {
    expect(canReject('PATIENT')).toBe(true);
    expect(canReject('REPRESENTATIVE')).toBe(true);
    expect(canReject('WITNESS')).toBe(false);
    expect(canReject('INTERPRETER')).toBe(false);
    expect(canReject('PROFESSIONAL')).toBe(false);
  });

  it('sin firma de quien deniega, el profesional debe escribir un motivo de al menos 10 caracteres', () => {
    const rejection = { role: 'PATIENT' as const, reason: 'No', willSign: false };
    expect(needsVerbalReason(rejection, false)).toBe(true);
    expect(needsVerbalReason({ ...rejection, reason: 'No quiere firmar ni operarse' }, false)).toBe(false);
    expect(needsVerbalReason(rejection, true)).toBe(false); // si firmó, el motivo es opcional
  });

  it('cuerpo para el servidor', () => {
    expect(toConsentPayload({ role: 'REPRESENTATIVE', reason: '  prefiere esperar ', willSign: true }))
      .toEqual({ decision: 'REJECTED', role: 'REPRESENTATIVE', reason: 'prefiere esperar' });
  });
});
