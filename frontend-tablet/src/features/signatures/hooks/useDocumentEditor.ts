import { useState, useCallback, useMemo } from 'react';
import type { Document } from '../../../types/index';
import { usePrivacyNotice } from './usePrivacyNotice';
import type { DocSignerRole, SlotDef } from '../signers';
import { useSignatureFlow } from './useSignatureFlow';
import { useHandoff } from './useHandoff';
import { canEditField, handoffSlots, isLockedMode, type OwnedField } from '../handoff';
import type { TemplateElement } from '../components/DocumentOverlayLayer';
import { canConfirmWith, editorSlots, FALLBACK_DEF, isLockedByRejection, parseTemplateElements } from '../editorRules';
import { useSignatureCanvases } from './useSignatureCanvases';
import { useConsentRejection } from './useConsentRejection';
import { useSignerTurns } from './useSignerTurns';
import { useSignatureSubmit } from './useSignatureSubmit';
import { useEditorIdle } from './useEditorIdle';

export { FALLBACK_FIELD } from '../editorRules';
export type { ConfirmOptions } from './useSignatureSubmit';

interface PdfState {
  numPages: number;
  currentPage: number;
}

/**
 * Estado del editor de firma. Reúne los sub-hooks de cada bloque: lienzos de firma, traspaso (B3),
 * negativa (B4), envío (A2/A3/B1) e inactividad.
 *
 * @param pdfBlob PDF original tal como se descargó y se muestra: su hash vincula el vector biométrico (A2)
 * @param pdf páginas del PDF: B3 cuenta las que ve cada firmante
 */
export function useDocumentEditor(document: Document, onClose: () => void, pdfBlob: Blob | null = null, pdf: PdfState = { numPages: 0, currentPage: 1 }) {
  const templateElements: TemplateElement[] = useMemo(
    () => parseTemplateElements<TemplateElement>(document.template?.schemaJson),
    [document.template],
  );

  const hasTemplate = templateElements.length > 0;
  const requireFullRead = document.template?.requireFullRead === true;
  /** B1: firmantes de la plantilla (sin firmas en la plantilla: el paciente en la firma libre). */
  const slots: SlotDef[] = useMemo(() => editorSlots(templateElements, hasTemplate), [templateElements, hasTemplate]);

  const [fieldValues, setFieldValues] = useState<Record<string, string | boolean>>({});
  const canvases = useSignatureCanvases(slots);
  const { sigCanvasRefs, hasSigned, slotSigned, isFieldSigned, fieldsOf, clearFields, handleSignEnd } = canvases;

  const { submitState, errorMessage, submitSignature, resetError } = useSignatureFlow();
  const [validationError, setValidationError] = useState<string>('');
  /** F7: texto informativo (RGPD art. 13) que se muestra en el editor; su hash va con la firma. */
  const privacyNotice = usePrivacyNotice();

  /** B3: traspaso de la tablet a cada firmante. */
  const handoff = useHandoff({ numPages: pdf.numPages, currentPage: pdf.currentPage, requireFullRead });
  const { mode, readingDone } = handoff;
  const locked = isLockedMode(mode);

  const { isWarning, remainingWarningTime } = useEditorIdle(document.id, onClose, handoff, locked, submitState === 'success');

  // ── B4: denegación del consentimiento ─────────────────────────────
  const consent = useConsentRejection({ handoff, templateElements, setFieldValues, clearFields, fieldsOf, setValidationError });
  const { rejection, setRejection, setReasonRequest } = consent;

  // ── B3: traspaso ─────────────────────────────────────────────────
  const turns = useSignerTurns({
    handoff, templateElements, fieldValues, rejection, setRejection,
    isFieldSigned, fieldsOf, clearFields, setValidationError, resetError,
  });
  const { signerIdentities, setSignerIdentities } = turns;

  const submit = useSignatureSubmit({
    document, pdfBlob, numPages: pdf.numPages, privacyNotice, hasTemplate, templateElements, slots, fieldValues,
    sigCanvasRefs, isFieldSigned, signerIdentities, setSignerIdentities, turns: handoff.turns,
    rejection, setRejection, setReasonRequest, setValidationError, submitSignature, resetError,
  });

  /** ¿Se puede tocar el campo ahora? (B3: según quién tiene la tablet) */
  // B4: tras denegar, los campos de valor de quien deniega (p. ej. «Acepto») quedan bloqueados
  const isFieldEditable = useCallback((el: OwnedField) => canEditField(el, mode, readingDone)
    && !isLockedByRejection(el, rejection), [mode, readingDone, rejection]);
  const fallbackEditable = canEditField(FALLBACK_DEF, mode, readingDone);

  /** Solo se borra lo de quien tiene la tablet: el profesional no borra la firma del paciente ni al revés. */
  const handleClearSignature = useCallback(() => {
    const role: DocSignerRole = mode.kind === 'signer' ? mode.role : 'PROFESSIONAL';
    clearFields(fieldsOf(role));
  }, [mode, clearFields, fieldsOf]);

  /** Profesional: se puede enviar si están todas las firmas obligatorias o, con la negativa, las suyas. */
  const canConfirm = canConfirmWith(rejection, slots, slotSigned, hasSigned);

  return {
    templateElements,
    hasTemplate,
    slots,
    handoffSlots: handoffSlots(slots),
    slotSigned,
    fieldValues,
    setFieldValues,
    sigCanvasRefs,
    hasSigned,
    submitState,
    isSubmitting: submitState === 'submitting',
    displayError: validationError || errorMessage,
    isWarning,
    remainingWarningTime,
    handleClearSignature,
    handleSignEnd,
    handleConfirm: submit.handleConfirm,
    justificationRequest: submit.justificationRequest,
    cancelJustification: submit.cancelJustification,
    identityRequest: submit.identityRequest,
    cancelIdentity: submit.cancelIdentity,
    confirmIdentities: submit.confirmIdentities,
    signerIdentities,
    privacyNotice,
    // B3
    handoff,
    locked,
    requireFullRead,
    isFieldEditable,
    fallbackEditable,
    startHandoff: turns.startHandoff,
    redoHandoff: turns.redoHandoff,
    confirmPreparedIdentity: turns.confirmPreparedIdentity,
    finishTurn: turns.finishTurn,
    // B4
    rejection,
    rejectConsent: consent.rejectConsent,
    withdrawRejection: consent.withdrawRejection,
    registerVerbalRejection: consent.registerVerbalRejection,
    cancelRejection: consent.cancelRejection,
    dismissReason: consent.dismissReason,
    reasonRequest: consent.reasonRequest,
    confirmRejectionReason: submit.confirmRejectionReason,
    canConfirm,
  };
}
