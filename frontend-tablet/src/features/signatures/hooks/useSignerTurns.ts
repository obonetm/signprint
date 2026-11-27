import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';
import { identityError, type DocSignerRole, type SignerIdentity } from '../signers';
import type { Rejection } from '../consent';
import { validateFieldValues, type FieldValues } from '../fields';
import { ownValueFields, turnSignatureError, type IsFieldSigned } from '../editorRules';
import type { TemplateElement } from '../components/DocumentOverlayLayer';
import type { useHandoff } from './useHandoff';

interface UseSignerTurnsParams {
  handoff: ReturnType<typeof useHandoff>;
  templateElements: TemplateElement[];
  fieldValues: FieldValues;
  rejection: Rejection | null;
  setRejection: Dispatch<SetStateAction<Rejection | null>>;
  isFieldSigned: IsFieldSigned;
  fieldsOf: (role: DocSignerRole) => string[];
  clearFields: (ids: string[]) => void;
  setValidationError: (message: string) => void;
  resetError: () => void;
}

/** B3 · Traspaso de la tablet: identificar a quien la recibe, entregarla, repetir un turno y terminarlo. */
export function useSignerTurns({
  handoff, templateElements, fieldValues, rejection, setRejection,
  isFieldSigned, fieldsOf, clearFields, setValidationError, resetError,
}: UseSignerTurnsParams) {
  const { mode } = handoff;
  const [signerIdentities, setSignerIdentities] = useState<SignerIdentity[]>([]);

  /** Entregar la tablet: primero se identifica a quien la recibe (si aún no lo está). */
  const startHandoff = useCallback((role: DocSignerRole) => {
    setValidationError('');
    resetError();
    const known = signerIdentities.find(i => i.role === role);
    if (known && identityError(known) === null) handoff.handover(role);
    else handoff.prepare(role);
  }, [signerIdentities, handoff, resetError, setValidationError]);

  /** Repetir el turno de un firmante: se borran sus firmas (y su negativa) y vuelve a recibir la tablet. */
  const redoHandoff = useCallback((role: DocSignerRole) => {
    clearFields(fieldsOf(role));
    setRejection(prev => (prev?.role === role ? null : prev));
    handoff.resetTurn(role);
    startHandoff(role);
  }, [clearFields, fieldsOf, handoff, startHandoff, setRejection]);

  const confirmPreparedIdentity = useCallback((identities: SignerIdentity[]) => {
    setSignerIdentities(prev => [...prev.filter(p => !identities.some(i => i.role === p.role)), ...identities]);
    if (mode.kind === 'prepare') handoff.handover(mode.role);
  }, [mode, handoff]);

  /** El firmante pulsa «He terminado»: sus campos (firmas y valores obligatorios) deben estar completos. */
  const finishTurn = useCallback(() => {
    if (mode.kind !== 'signer') return;
    const rejecting = rejection?.role === mode.role;
    const signatureError = turnSignatureError(mode.role, fieldsOf(mode.role), isFieldSigned);
    if (signatureError) {
      setValidationError(signatureError);
      return;
    }
    const ownValues = rejecting ? [] : ownValueFields(templateElements, mode.role);
    const valuesError = validateFieldValues(ownValues, fieldValues);
    if (valuesError) {
      setValidationError(valuesError);
      return;
    }
    setValidationError('');
    handoff.finish();
  }, [mode, fieldsOf, isFieldSigned, templateElements, fieldValues, handoff, rejection, setValidationError]);

  return { signerIdentities, setSignerIdentities, startHandoff, redoHandoff, confirmPreparedIdentity, finishTurn };
}
