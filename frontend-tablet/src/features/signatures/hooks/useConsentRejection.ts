import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';
import type { DocSignerRole } from '../signers';
import type { Rejection } from '../consent';
import type { FieldValues } from '../fields';
import { ownValueFields } from '../editorRules';
import type { TemplateElement } from '../components/DocumentOverlayLayer';
import type { useHandoff } from './useHandoff';

interface UseConsentRejectionParams {
  handoff: ReturnType<typeof useHandoff>;
  templateElements: TemplateElement[];
  setFieldValues: Dispatch<SetStateAction<FieldValues>>;
  clearFields: (ids: string[]) => void;
  fieldsOf: (role: DocSignerRole) => string[];
  setValidationError: (message: string) => void;
}

/** B4 · Denegación del consentimiento: quién deniega, si firma su negativa y el motivo verbal. */
export function useConsentRejection({ handoff, templateElements, setFieldValues, clearFields, fieldsOf, setValidationError }: UseConsentRejectionParams) {
  const { mode } = handoff;
  /** B4: el paciente o su representante no da su consentimiento. */
  const [rejection, setRejection] = useState<Rejection | null>(null);
  /** B4: negativa sin firma: el profesional debe escribir el motivo antes de enviar. */
  const [reasonRequest, setReasonRequest] = useState(false);

  /** Borra los valores que la persona hubiera marcado (p. ej. «Acepto»): con la negativa no se envían. */
  const clearValuesOf = useCallback((role: DocSignerRole) => {
    const own = ownValueFields(templateElements, role).map(el => el.id);
    if (own.length > 0) setFieldValues(prev => Object.fromEntries(Object.entries(prev).filter(([id]) => !own.includes(id))));
  }, [templateElements, setFieldValues]);

  /** Quien tiene la tablet deniega: firmará su negativa o no firmará nada (y termina su turno). */
  const rejectConsent = useCallback((reason: string, willSign: boolean) => {
    if (mode.kind !== 'signer') return;
    clearValuesOf(mode.role);
    setRejection({ role: mode.role, reason: reason.trim(), willSign });
    setValidationError('');
    if (!willSign) {
      clearFields(fieldsOf(mode.role));
      handoff.finish();
    }
  }, [mode, clearValuesOf, clearFields, fieldsOf, handoff, setValidationError]);

  /** Cambia de opinión durante su turno: sí da su consentimiento. */
  const withdrawRejection = useCallback(() => setRejection(null), []);

  /** El profesional registra una negativa verbal (la persona no quiere ni coger la tablet). */
  const registerVerbalRejection = useCallback((role: DocSignerRole) => {
    clearFields(fieldsOf(role));
    clearValuesOf(role);
    handoff.resetTurn(role);
    setRejection({ role, reason: '', willSign: false });
  }, [clearFields, fieldsOf, clearValuesOf, handoff]);

  const cancelRejection = useCallback(() => { setRejection(null); setReasonRequest(false); }, []);
  const dismissReason = useCallback(() => setReasonRequest(false), []);

  return {
    rejection,
    setRejection,
    reasonRequest,
    setReasonRequest,
    rejectConsent,
    withdrawRejection,
    registerVerbalRejection,
    cancelRejection,
    dismissReason,
  };
}
