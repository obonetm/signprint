import type { Document, SignatureElement } from '../../types/index';
import { buildBiometricRecord, type FieldCapture } from './biometrics/capture';
import { isSignatureType } from './fields';
import { toSignerPayload, type SignerIdentity, type SlotDef } from './signers';
import { toHandoffPayload, type Turn } from './handoff';
import { toConsentPayload, type Rejection } from './consent';
import { FALLBACK_FIELD } from './editorRules';
import type { SignaturePayload } from './services/SignatureSyncService';

/** Lo que se lee del lienzo de cada campo de firma. */
export interface SignatureCanvas {
  isEmpty: () => boolean;
  toDataURL: (type?: string) => string;
  getBiometricCapture: () => FieldCapture | null;
}

/** Campo de firma de la plantilla con su posición en el PDF. */
export interface PlacedField {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  page: number;
}

export interface CollectedSignatures {
  elements: SignatureElement[];
  captures: Array<{ fieldId: string; capture: FieldCapture }>;
}

/** Posición fija de la firma libre (documento sin plantilla). */
export const FALLBACK_GEOMETRY = { x: 350, y: 680, width: 180, height: 60, pagina: 1 };

/**
 * Imagen y captura biométrica de cada firma, en el orden de la plantilla (A3: el servidor
 * empareja los resúmenes por ese orden). Sin plantilla, solo la firma libre y sin `campoId`.
 */
export function collectSignatures(
  templateElements: PlacedField[],
  hasTemplate: boolean,
  canvasOf: (fieldId: string) => SignatureCanvas | null | undefined,
): CollectedSignatures {
  const out: CollectedSignatures = { elements: [], captures: [] };
  const addSignature = (fieldId: string, geometry: Omit<SignatureElement, 'tipo' | 'valor'>, withId: boolean) => {
    const canvas = canvasOf(fieldId);
    if (!canvas || canvas.isEmpty()) return;
    out.elements.push({ tipo: 'firma', valor: canvas.toDataURL('image/png'), ...geometry, ...(withId ? { campoId: fieldId } : {}) });
    const capture = canvas.getBiometricCapture();
    if (capture) out.captures.push({ fieldId, capture });
  };

  if (hasTemplate) {
    for (const el of templateElements) {
      if (isSignatureType(el.type)) addSignature(el.id, { x: el.x, y: el.y, width: el.width, height: el.height, pagina: el.page }, true);
    }
  } else {
    addSignature(FALLBACK_FIELD, FALLBACK_GEOMETRY, false);
  }
  return out;
}

export interface PayloadInput {
  document: Pick<Document, 'version' | 'signNonce'>;
  elements: SignatureElement[];
  captures: CollectedSignatures['captures'];
  /** A2: hash del PDF que el firmante tiene delante (null si aún no se ha calculado). */
  documentSha256: string | null;
  /** F7: hash del texto informativo mostrado. */
  privacyNoticeSha256?: string;
  justification?: string;
  toIdentify: SlotDef[];
  identities: SignerIdentity[];
  turns: Turn[];
  signedSlots: SlotDef[];
  numPages: number;
  rejection: Rejection | null;
}

/** Cuerpo que se entrega a SignatureSyncService (cifrado y cola offline incluidos). */
export function buildSignaturePayload(input: PayloadInput): SignaturePayload {
  const { document, captures, documentSha256, privacyNoticeSha256, justification, rejection } = input;
  return {
    elements: input.elements,
    version: document.version,
    biometric: captures.length > 0 ? buildBiometricRecord(captures) : null,
    bindingContext: document.signNonce && documentSha256 ? { nonce: document.signNonce, documentSha256 } : null,
    ...(justification ? { evidenceJustification: justification } : {}),
    ...(privacyNoticeSha256 ? { privacyNoticeSha256 } : {}),
    signers: input.toIdentify.map(s => toSignerPayload(input.identities.find(i => i.role === s.role) as SignerIdentity)),
    // B3: cómo fue el turno de cada firmante con la tablet bloqueada
    handoff: toHandoffPayload(input.turns, input.signedSlots.map(s => s.role), input.numPages),
    ...(rejection ? { consentDecision: toConsentPayload(rejection) } : {}),
  };
}
