import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BiometricSignaturePadRef } from '../components/BiometricSignaturePad';
import type { DocSignerRole, SlotDef } from '../signers';
import { allRequiredSigned, computeSlotSigned, fieldsOfRole } from '../editorRules';

/**
 * Lienzos de firma del documento: qué campos están firmados, qué firmantes han terminado
 * y si ya están todas las firmas obligatorias.
 */
export function useSignatureCanvases(slots: SlotDef[]) {
  const sigCanvasRefs = useRef<Record<string, BiometricSignaturePadRef | null>>({});
  const [hasSigned, setHasSigned] = useState<boolean>(false);
  /** Se incrementa al firmar o borrar: recalcula el estado de cada firmante. */
  const [signRevision, setSignRevision] = useState(0);

  const isFieldSigned = useCallback((fieldId: string) => {
    const canvas = sigCanvasRefs.current[fieldId];
    return !!canvas && !canvas.isEmpty();
  }, []);

  const fieldsOf = useCallback((role: DocSignerRole): string[] => fieldsOfRole(slots, role), [slots]);

  /** Firmantes con todos sus campos firmados (se recalcula con signRevision). */
  const slotSigned = useMemo(() => {
    void signRevision;
    return computeSlotSigned(slots, isFieldSigned);
  }, [slots, isFieldSigned, signRevision]);

  const clearFields = useCallback((ids: string[]) => {
    ids.forEach(id => sigCanvasRefs.current[id]?.clear());
    setSignRevision(r => r + 1);
  }, []);

  /** Se puede confirmar cuando todos los firmantes OBLIGATORIOS han firmado todos sus campos. */
  const checkAllSignatures = useCallback(() => {
    setHasSigned(allRequiredSigned(slots, isFieldSigned));
  }, [slots, isFieldSigned]);

  const handleSignEnd = useCallback(() => {
    checkAllSignatures();
    setSignRevision(r => r + 1);
  }, [checkAllSignatures]);

  useEffect(() => {
    checkAllSignatures();
  }, [checkAllSignatures, signRevision]);

  return { sigCanvasRefs, hasSigned, slotSigned, isFieldSigned, fieldsOf, clearFields, handleSignEnd };
}
