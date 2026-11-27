import { useCallback, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { Document } from '../../../types/index';
import type { BiometricSignaturePadRef } from '../components/BiometricSignaturePad';
import type { TemplateElement } from '../components/DocumentOverlayLayer';
import { blobSha256, sha256Hex } from '../biometrics/binding';
import type { EvidenceShortfall } from '../biometrics/evidence';
import type { SignerIdentity, SlotDef } from '../signers';
import { buildValueElements, validateFieldValues, type FieldValues } from '../fields';
import type { Turn } from '../handoff';
import { needsVerbalReason, type Rejection } from '../consent';
import {
  blockingShortfallError, evidenceShortfalls, hasMissingIdentity, signersToIdentify,
  slotsSignatureError, withRejectionReason, type IsFieldSigned,
} from '../editorRules';
import { buildSignaturePayload, collectSignatures } from '../signaturePayload';
import type { SignaturePayload } from '../services/SignatureSyncService';

export interface ConfirmOptions {
  /** A3: justificación para firmar por debajo del nivel mínimo. */
  justification?: string;
  /** B1: identificación de los firmantes (si no se pasa, se usa la última confirmada). */
  signers?: SignerIdentity[];
  /** B4: motivo de la negativa verbal que escribe el profesional. */
  rejectionReason?: string;
}

interface UseSignatureSubmitParams {
  document: Document;
  /** PDF original tal como se descargó y se muestra: su hash vincula el vector biométrico (A2). */
  pdfBlob: Blob | null;
  numPages: number;
  privacyNotice: string | null | undefined;
  hasTemplate: boolean;
  templateElements: TemplateElement[];
  slots: SlotDef[];
  fieldValues: FieldValues;
  sigCanvasRefs: RefObject<Record<string, BiometricSignaturePadRef | null>>;
  isFieldSigned: IsFieldSigned;
  signerIdentities: SignerIdentity[];
  setSignerIdentities: Dispatch<SetStateAction<SignerIdentity[]>>;
  turns: Turn[];
  rejection: Rejection | null;
  setRejection: Dispatch<SetStateAction<Rejection | null>>;
  setReasonRequest: Dispatch<SetStateAction<boolean>>;
  setValidationError: (message: string) => void;
  submitSignature: (documentId: string, payload: SignaturePayload) => Promise<void>;
  resetError: () => void;
}

/**
 * Envío de la firma: comprueba firmas, valores, identidades, negativa y nivel de evidencia
 * (abriendo el diálogo que haga falta) y entrega el cuerpo a useSignatureFlow.
 */
export function useSignatureSubmit(p: UseSignatureSubmitParams) {
  const {
    document, pdfBlob, numPages, privacyNotice, hasTemplate, templateElements, slots, fieldValues,
    sigCanvasRefs, isFieldSigned, signerIdentities, setSignerIdentities, turns,
    rejection, setRejection, setReasonRequest, setValidationError, submitSignature, resetError,
  } = p;
  /** A3: firmas por debajo del mínimo que la plantilla permite justificar (abre el diálogo de justificación). */
  const [justificationRequest, setJustificationRequest] = useState<EvidenceShortfall[] | null>(null);
  /** B1: firmantes que hay que identificar antes de enviar (abre el diálogo de identificación). */
  const [identityRequest, setIdentityRequest] = useState<SlotDef[] | null>(null);

  const handleConfirm = useCallback(async (options: ConfirmOptions = {}) => {
    setValidationError('');
    resetError();

    // B1: cada firmante firma todos sus campos o, si es opcional, ninguno
    const signaturesError = slotsSignatureError(slots, isFieldSigned, rejection);
    if (signaturesError) {
      setValidationError(signaturesError);
      return;
    }
    // B2: valores obligatorios y formatos antes de enviar (el servidor lo vuelve a comprobar)
    const valuesError = hasTemplate && !rejection ? validateFieldValues(templateElements, fieldValues) : null;
    if (valuesError) {
      setValidationError(valuesError);
      return;
    }
    const { elements, captures } = collectSignatures(templateElements, hasTemplate, id => sigCanvasRefs.current[id]);
    if (hasTemplate) elements.push(...buildValueElements(templateElements, fieldValues));

    // B1: identificación de los firmantes que han firmado (el profesional es el de la sesión)
    const signedSlots = slots.filter(s => s.fieldIds.some(isFieldSigned));
    const toIdentify = signersToIdentify(slots, signedSlots, rejection);
    const identities = options.signers ?? signerIdentities;
    if (hasMissingIdentity(toIdentify, identities)) {
      setIdentityRequest(toIdentify);
      return;
    }
    setIdentityRequest(null);

    // B4: negativa sin firma de quien deniega: el profesional escribe el motivo
    const effectiveRejection = withRejectionReason(rejection, options.rejectionReason);
    if (effectiveRejection && needsVerbalReason(effectiveRejection, signedSlots.some(s => s.role === effectiveRejection.role))) {
      setReasonRequest(true);
      return;
    }
    setReasonRequest(false);
    if (effectiveRejection !== rejection) setRejection(effectiveRejection);

    // A3: aviso previo si alguna firma no llega al nivel mínimo de la plantilla (el servidor lo vuelve a calcular)
    if (hasTemplate) {
      const shortfalls = evidenceShortfalls(templateElements, isFieldSigned, captures);
      const blocking = shortfalls.find(s => !s.allowOverride);
      if (blocking) {
        setValidationError(blockingShortfallError(blocking));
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

    await submitSignature(document.id, buildSignaturePayload({
      document: { version: document.version, signNonce: document.signNonce }, elements, captures, documentSha256, privacyNoticeSha256,
      justification: options.justification, toIdentify, identities, turns, signedSlots, numPages,
      rejection: effectiveRejection,
    }));
  }, [document.id, document.version, document.signNonce, pdfBlob, privacyNotice, hasTemplate, templateElements, slots, fieldValues, signerIdentities, isFieldSigned, sigCanvasRefs,
    submitSignature, resetError, turns, numPages, rejection, setRejection, setReasonRequest, setValidationError]);

  const cancelJustification = useCallback(() => setJustificationRequest(null), []);
  const cancelIdentity = useCallback(() => setIdentityRequest(null), []);

  /** B1: el diálogo de identificación confirma y se continúa con el envío. */
  const confirmIdentities = useCallback((identities: SignerIdentity[]) => {
    setSignerIdentities(identities);
    void handleConfirm({ signers: identities });
  }, [handleConfirm, setSignerIdentities]);

  /** B4: el profesional ha escrito el motivo de la negativa verbal. */
  const confirmRejectionReason = useCallback((reason: string) => {
    void handleConfirm({ rejectionReason: reason });
  }, [handleConfirm]);

  return {
    handleConfirm,
    justificationRequest,
    cancelJustification,
    identityRequest,
    cancelIdentity,
    confirmIdentities,
    confirmRejectionReason,
  };
}
