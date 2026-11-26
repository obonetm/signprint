import { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import api, { API_BASE } from '../../../lib/api';
import type { Document, SignatureElement } from '../../../types/index';
import type { BiometricSignaturePadRef } from '../components/BiometricSignaturePad';
import { buildBiometricRecord, type FieldCapture } from '../biometrics/capture';
import { blobSha256, sha256Hex } from '../biometrics/binding';
import { usePrivacyNotice } from './usePrivacyNotice';
import { findShortfalls, LEVEL_HINT, summarizeEvidence, type EvidenceShortfall } from '../biometrics/evidence';
import { deriveSlots, identityError, SIGNER_ROLE_LABEL, toSignerPayload, type DocSignerRole, type SignerIdentity, type SlotDef } from '../signers';
import { buildValueElements, isSignatureType, validateFieldValues } from '../fields';
import { useIdleTimer } from '../../../hooks/useIdleTimer';
import { useSignatureFlow } from './useSignatureFlow';
import { useHandoff } from './useHandoff';
import { canEditField, fieldOwner, handoffSlots, isLockedMode, toHandoffPayload, type OwnedField } from '../handoff';
import { needsVerbalReason, toConsentPayload, type Rejection } from '../consent';
import { TemplateElement } from '../components/DocumentOverlayLayer';

/** Campo de la firma libre (documento sin plantilla). */
export const FALLBACK_FIELD = 'fallback';
const FALLBACK_DEF: OwnedField = { id: FALLBACK_FIELD, type: 'firma', signerRole: 'PATIENT' };

/** Inactividad: con el profesional, se libera el documento; con la tablet en manos del firmante, se le pide devolverla. */
const IDLE_PROFESSIONAL_SECONDS = 60;
const IDLE_SIGNER_SECONDS = 300;

export interface ConfirmOptions {
  /** A3: justificación para firmar por debajo del nivel mínimo. */
  justification?: string;
  /** B1: identificación de los firmantes (si no se pasa, se usa la última confirmada). */
  signers?: SignerIdentity[];
  /** B4: motivo de la negativa verbal que escribe el profesional. */
  rejectionReason?: string;
}

interface PdfState {
  numPages: number;
  currentPage: number;
}

/**
 * @param pdfBlob PDF original tal como se descargó y se muestra: su hash vincula el vector biométrico (A2)
 * @param pdf páginas del PDF: B3 cuenta las que ve cada firmante
 */
export function useDocumentEditor(document: Document, onClose: () => void, pdfBlob: Blob | null = null, pdf: PdfState = { numPages: 0, currentPage: 1 }) {
  const templateElements: TemplateElement[] = useMemo(() => {
    if (document.template?.schemaJson) {
      try {
        return JSON.parse(document.template.schemaJson) as TemplateElement[];
      } catch (e) {
        console.error('Error parsing template schema:', e);
      }
    }
    return [];
  }, [document.template]);

  const hasTemplate = templateElements.length > 0;
  const requireFullRead = document.template?.requireFullRead === true;
  /** B1: firmantes de la plantilla (sin firmas en la plantilla: el paciente en la firma libre). */
  const slots: SlotDef[] = useMemo(() => {
    const derived = deriveSlots(templateElements);
    if (derived.length === 1 && derived[0].fieldIds.length === 0) {
      // Plantilla sin campos de firma (solo texto/casillas): nadie firma. Sin plantilla: firma libre del paciente.
      return hasTemplate ? [] : [{ ...derived[0], fieldIds: [FALLBACK_FIELD] }];
    }
    return derived;
  }, [templateElements, hasTemplate]);

  const [fieldValues, setFieldValues] = useState<Record<string, string | boolean>>({});
  const sigCanvasRefs = useRef<Record<string, BiometricSignaturePadRef | null>>({});
  const [hasSigned, setHasSigned] = useState<boolean>(false);
  /** Se incrementa al firmar o borrar: recalcula el estado de cada firmante. */
  const [signRevision, setSignRevision] = useState(0);

  const { submitState, errorMessage, submitSignature, resetError } = useSignatureFlow();
  const [validationError, setValidationError] = useState<string>('');
  /** A3: firmas por debajo del mínimo que la plantilla permite justificar (abre el diálogo de justificación). */
  const [justificationRequest, setJustificationRequest] = useState<EvidenceShortfall[] | null>(null);
  /** B1: firmantes que hay que identificar antes de enviar (abre el diálogo de identificación). */
  const [identityRequest, setIdentityRequest] = useState<SlotDef[] | null>(null);
  const [signerIdentities, setSignerIdentities] = useState<SignerIdentity[]>([]);
  /** B4: el paciente o su representante no da su consentimiento. */
  const [rejection, setRejection] = useState<Rejection | null>(null);
  /** B4: negativa sin firma: el profesional debe escribir el motivo antes de enviar. */
  const [reasonRequest, setReasonRequest] = useState(false);
  /** F7: texto informativo (RGPD art. 13) que se muestra en el editor; su hash va con la firma. */
  const privacyNotice = usePrivacyNotice();

  /** B3: traspaso de la tablet a cada firmante. */
  const handoff = useHandoff({ numPages: pdf.numPages, currentPage: pdf.currentPage, requireFullRead });
  const { mode, readingDone } = handoff;
  const locked = isLockedMode(mode);

  const handleUnclaim = async () => {
    try {
      await api.delete(`${API_BASE}/api/documents/${document.id}/claim`);
    } catch (e) {
      console.error(e);
    }
    onClose();
  };

  // Con la tablet en manos del firmante nunca se cierra el documento (dejaría ver la bandeja): se le pide devolverla
  const onIdleTimeout = () => {
    if (mode.kind === 'signer') handoff.finish();
    else if (!locked) void handleUnclaim();
  };
  const { isWarning, remainingWarningTime } = useIdleTimer({
    timeoutSeconds: locked ? IDLE_SIGNER_SECONDS : IDLE_PROFESSIONAL_SECONDS,
    warningSeconds: locked ? 15 : 5,
    onTimeout: onIdleTimeout,
  });

  const isFieldSigned = useCallback((fieldId: string) => {
    const canvas = sigCanvasRefs.current[fieldId];
    return !!canvas && !canvas.isEmpty();
  }, []);

  /** ¿Se puede tocar el campo ahora? (B3: según quién tiene la tablet) */
  // B4: tras denegar, los campos de valor de quien deniega (p. ej. «Acepto») quedan bloqueados
  const isFieldEditable = useCallback((el: OwnedField) => canEditField(el, mode, readingDone)
    && !(rejection && !isSignatureType(el.type) && fieldOwner(el) === rejection.role), [mode, readingDone, rejection]);
  const fallbackEditable = canEditField(FALLBACK_DEF, mode, readingDone);

  const fieldsOf = useCallback((role: DocSignerRole): string[] => slots.find(s => s.role === role)?.fieldIds ?? [], [slots]);

  /** Firmantes con todos sus campos firmados (se recalcula con signRevision). */
  const slotSigned = useMemo(() => {
    void signRevision;
    const out: Partial<Record<DocSignerRole, boolean>> = {};
    for (const s of slots) out[s.role] = s.fieldIds.length > 0 && s.fieldIds.every(isFieldSigned);
    return out;
  }, [slots, isFieldSigned, signRevision]);

  const clearFields = useCallback((ids: string[]) => {
    ids.forEach(id => sigCanvasRefs.current[id]?.clear());
    setSignRevision(r => r + 1);
  }, []);

  /** Solo se borra lo de quien tiene la tablet: el profesional no borra la firma del paciente ni al revés. */
  const handleClearSignature = useCallback(() => {
    const role: DocSignerRole = mode.kind === 'signer' ? mode.role : 'PROFESSIONAL';
    clearFields(fieldsOf(role));
  }, [mode, clearFields, fieldsOf]);

  /** Se puede confirmar cuando todos los firmantes OBLIGATORIOS han firmado todos sus campos. */
  const checkAllSignatures = useCallback(() => {
    setHasSigned(slots.filter(s => s.required).every(s => s.fieldIds.every(isFieldSigned)));
  }, [slots, isFieldSigned]);

  const handleSignEnd = useCallback(() => {
    checkAllSignatures();
    setSignRevision(r => r + 1);
  }, [checkAllSignatures]);

  useEffect(() => {
    checkAllSignatures();
  }, [checkAllSignatures, signRevision]);

  // ── B3: traspaso ─────────────────────────────────────────────────
  /** Entregar la tablet: primero se identifica a quien la recibe (si aún no lo está). */
  const startHandoff = useCallback((role: DocSignerRole) => {
    setValidationError('');
    resetError();
    const known = signerIdentities.find(i => i.role === role);
    if (known && identityError(known) === null) handoff.handover(role);
    else handoff.prepare(role);
  }, [signerIdentities, handoff, resetError]);

  /** Repetir el turno de un firmante: se borran sus firmas (y su negativa) y vuelve a recibir la tablet. */
  const redoHandoff = useCallback((role: DocSignerRole) => {
    clearFields(fieldsOf(role));
    setRejection(prev => (prev?.role === role ? null : prev));
    handoff.resetTurn(role);
    startHandoff(role);
  }, [clearFields, fieldsOf, handoff, startHandoff]);

  const confirmPreparedIdentity = useCallback((identities: SignerIdentity[]) => {
    setSignerIdentities(prev => [...prev.filter(p => !identities.some(i => i.role === p.role)), ...identities]);
    if (mode.kind === 'prepare') handoff.handover(mode.role);
  }, [mode, handoff]);

  /** El firmante pulsa «He terminado»: sus campos (firmas y valores obligatorios) deben estar completos. */
  const finishTurn = useCallback(() => {
    if (mode.kind !== 'signer') return;
    const label = SIGNER_ROLE_LABEL[mode.role];
    const ids = fieldsOf(mode.role);
    const rejecting = rejection?.role === mode.role;
    if (ids.length > 0 && !ids.every(isFieldSigned)) {
      setValidationError(ids.length > 1 ? 'Falta alguna de sus firmas: firme en todos los recuadros con su nombre.' : `Falta la firma de ${label.toLowerCase()}.`);
      return;
    }
    const ownValues = rejecting ? [] : templateElements.filter(el => !isSignatureType(el.type) && fieldOwner(el) === mode.role);
    const valuesError = validateFieldValues(ownValues, fieldValues);
    if (valuesError) {
      setValidationError(valuesError);
      return;
    }
    setValidationError('');
    handoff.finish();
  }, [mode, fieldsOf, isFieldSigned, templateElements, fieldValues, handoff, rejection]);

  // ── B4: denegación del consentimiento ─────────────────────────────
  /** Borra los valores que la persona hubiera marcado (p. ej. «Acepto»): con la negativa no se envían. */
  const clearValuesOf = useCallback((role: DocSignerRole) => {
    const own = templateElements.filter(el => !isSignatureType(el.type) && fieldOwner(el) === role).map(el => el.id);
    if (own.length > 0) setFieldValues(prev => Object.fromEntries(Object.entries(prev).filter(([id]) => !own.includes(id))));
  }, [templateElements]);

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
  }, [mode, clearValuesOf, clearFields, fieldsOf, handoff]);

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

  const handleConfirm = useCallback(async (options: ConfirmOptions = {}) => {
    const payloadElements: SignatureElement[] = [];
    const fieldCaptures: Array<{ fieldId: string; capture: FieldCapture }> = [];
    setValidationError('');
    resetError();

    // B1: cada firmante firma todos sus campos o, si es opcional, ninguno
    for (const slot of slots) {
      const signed = slot.fieldIds.filter(isFieldSigned).length;
      const label = SIGNER_ROLE_LABEL[slot.role];
      // B4: con la negativa solo sigue siendo obligatoria la firma del profesional
      if (signed === 0 && slot.required && !(rejection && slot.role !== 'PROFESSIONAL')) {
        setValidationError(slot.role === 'PROFESSIONAL' ? `Falta la firma de: ${label}.` : `Falta la firma de: ${label}. Entréguele la tablet.`);
        return;
      }
      if (signed > 0 && signed < slot.fieldIds.length) {
        setValidationError(`La firma de ${label} está incompleta: firme todos sus campos.`);
        return;
      }
    }

    const addSignature = (fieldId: string, geometry: Omit<SignatureElement, 'tipo' | 'valor'>, withId: boolean) => {
      const canvas = sigCanvasRefs.current[fieldId];
      if (!canvas || canvas.isEmpty()) return;
      payloadElements.push({ tipo: 'firma', valor: canvas.toDataURL('image/png'), ...geometry, ...(withId ? { campoId: fieldId } : {}) });
      const capture = canvas.getBiometricCapture();
      if (capture) fieldCaptures.push({ fieldId, capture });
    };

    if (hasTemplate) {
      // B2: valores obligatorios y formatos antes de enviar (el servidor lo vuelve a comprobar)
      const valuesError = rejection ? null : validateFieldValues(templateElements, fieldValues);
      if (valuesError) {
        setValidationError(valuesError);
        return;
      }
      for (const el of templateElements) {
        if (isSignatureType(el.type)) addSignature(el.id, { x: el.x, y: el.y, width: el.width, height: el.height, pagina: el.page }, true);
      }
      payloadElements.push(...buildValueElements(templateElements, fieldValues));
    } else {
      addSignature(FALLBACK_FIELD, { x: 350, y: 680, width: 180, height: 60, pagina: 1 }, false);
    }

    // B1: identificación de los firmantes que han firmado (el profesional es el de la sesión)
    const signedSlots = slots.filter(s => s.fieldIds.some(isFieldSigned));
    // B4: quien deniega se identifica aunque no firme
    const toIdentify = slots.filter(s => s.role !== 'PROFESSIONAL' && (signedSlots.includes(s) || s.role === rejection?.role));
    const identities = options.signers ?? signerIdentities;
    const missing = toIdentify.filter(s => {
      const identity = identities.find(i => i.role === s.role);
      return !identity || identityError(identity) !== null;
    });
    if (missing.length > 0) {
      setIdentityRequest(toIdentify);
      return;
    }
    setIdentityRequest(null);

    // B4: negativa sin firma de quien deniega: el profesional escribe el motivo
    const effectiveRejection = rejection && options.rejectionReason !== undefined ? { ...rejection, reason: options.rejectionReason } : rejection;
    if (effectiveRejection && needsVerbalReason(effectiveRejection, signedSlots.some(s => s.role === effectiveRejection.role))) {
      setReasonRequest(true);
      return;
    }
    setReasonRequest(false);
    if (effectiveRejection !== rejection) setRejection(effectiveRejection);

    // A3: aviso previo si alguna firma no llega al nivel mínimo de la plantilla (el servidor lo vuelve a calcular)
    if (hasTemplate) {
      const signedFields = templateElements.filter(el => isSignatureType(el.type) && isFieldSigned(el.id));
      const summaries = signedFields.map(el => {
        const capture = fieldCaptures.find(c => c.fieldId === el.id)?.capture;
        return capture ? summarizeEvidence(capture) : null;
      });
      const shortfalls = findShortfalls(signedFields, summaries);
      const blocking = shortfalls.find(s => !s.allowOverride);
      if (blocking) {
        setValidationError(`La firma ${blocking.field} exige ${blocking.required}: ${LEVEL_HINT[blocking.required]}. Borre y vuelva a firmar.`);
        return;
      }
      if (shortfalls.length > 0 && !options.justification) {
        setJustificationRequest(shortfalls);
        return;
      }
    }
    setJustificationRequest(null);

    // A2: vincular al nonce del reclamo y al hash del PDF que el firmante tiene delante
    const documentSha256 = pdfBlob ? await blobSha256(pdfBlob) : null;
    // F7: el servidor compara este hash con el texto vigente y lo deja en la hoja de evidencias
    const privacyNoticeSha256 = privacyNotice ? await sha256Hex(privacyNotice) : undefined;

    await submitSignature(document.id, {
      elements: payloadElements,
      version: document.version,
      biometric: fieldCaptures.length > 0 ? buildBiometricRecord(fieldCaptures) : null,
      bindingContext: document.signNonce && documentSha256 ? { nonce: document.signNonce, documentSha256 } : null,
      ...(options.justification ? { evidenceJustification: options.justification } : {}),
      ...(privacyNoticeSha256 ? { privacyNoticeSha256 } : {}),
      signers: toIdentify.map(s => toSignerPayload(identities.find(i => i.role === s.role) as SignerIdentity)),
      // B3: cómo fue el turno de cada firmante con la tablet bloqueada
      handoff: toHandoffPayload(handoff.turns, signedSlots.map(s => s.role), pdf.numPages),
      ...(effectiveRejection ? { consentDecision: toConsentPayload(effectiveRejection) } : {}),
    });
  }, [document.id, document.version, document.signNonce, pdfBlob, privacyNotice, hasTemplate, templateElements, slots, fieldValues, signerIdentities, isFieldSigned, submitSignature, resetError, handoff.turns, pdf.numPages, rejection]);

  const cancelJustification = useCallback(() => setJustificationRequest(null), []);
  const cancelIdentity = useCallback(() => setIdentityRequest(null), []);

  /** B1: el diálogo de identificación confirma y se continúa con el envío. */
  const confirmIdentities = useCallback((identities: SignerIdentity[]) => {
    setSignerIdentities(identities);
    void handleConfirm({ signers: identities });
  }, [handleConfirm]);

  /** B4: el profesional ha escrito el motivo de la negativa verbal. */
  const confirmRejectionReason = useCallback((reason: string) => {
    void handleConfirm({ rejectionReason: reason });
  }, [handleConfirm]);

  /** Profesional: se puede enviar si están todas las firmas obligatorias o, con la negativa, las suyas. */
  const canConfirm = rejection
    ? slots.filter(s => s.role === 'PROFESSIONAL' && s.required).every(s => slotSigned[s.role] === true)
    : hasSigned;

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
    handleConfirm,
    justificationRequest,
    cancelJustification,
    identityRequest,
    cancelIdentity,
    confirmIdentities,
    signerIdentities,
    privacyNotice,
    // B3
    handoff,
    locked,
    requireFullRead,
    isFieldEditable,
    fallbackEditable,
    startHandoff,
    redoHandoff,
    confirmPreparedIdentity,
    finishTurn,
    // B4
    rejection,
    rejectConsent,
    withdrawRejection,
    registerVerbalRejection,
    cancelRejection,
    dismissReason,
    reasonRequest,
    confirmRejectionReason,
    canConfirm,
  };
}
