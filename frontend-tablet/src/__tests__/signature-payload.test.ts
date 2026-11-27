import { describe, expect, it } from 'vitest';
import { buildSignaturePayload, collectSignatures, FALLBACK_GEOMETRY, type SignatureCanvas } from '../features/signatures/signaturePayload';
import { FALLBACK_FIELD } from '../features/signatures/editorRules';
import type { FieldCapture } from '../features/signatures/biometrics/capture';
import type { SignerIdentity, SlotDef } from '../features/signatures/signers';

/** Cuerpo de la firma extraído de useDocumentEditor (AUDITORIA.md §7, fase 10c). */

const capture = { startedAt: '2026-01-01T00:00:00.000Z' } as unknown as FieldCapture;
const canvas = (png: string, withCapture = true): SignatureCanvas => ({
  isEmpty: () => false,
  toDataURL: () => png,
  getBiometricCapture: () => (withCapture ? capture : null),
});
const empty: SignatureCanvas = { isEmpty: () => true, toDataURL: () => 'x', getBiometricCapture: () => null };

const box = { x: 1, y: 2, width: 3, height: 4, page: 2 };

describe('collectSignatures', () => {
  it('con plantilla: firmas e iniciales en orden, con su campo y su captura', () => {
    const canvases: Record<string, SignatureCanvas> = { a: canvas('A'), b: empty, c: canvas('C', false) };
    const out = collectSignatures(
      [{ id: 'a', type: 'firma', ...box }, { id: 't', type: 'texto', ...box }, { id: 'b', type: 'firma', ...box }, { id: 'c', type: 'iniciales', ...box }],
      true,
      id => canvases[id],
    );
    expect(out.elements).toEqual([
      { tipo: 'firma', valor: 'A', x: 1, y: 2, width: 3, height: 4, pagina: 2, campoId: 'a' },
      { tipo: 'firma', valor: 'C', x: 1, y: 2, width: 3, height: 4, pagina: 2, campoId: 'c' },
    ]);
    expect(out.captures).toEqual([{ fieldId: 'a', capture }]);
  });

  it('sin plantilla: la firma libre en su posición fija y sin campo', () => {
    const out = collectSignatures([], false, id => (id === FALLBACK_FIELD ? canvas('F') : undefined));
    expect(out.elements).toEqual([{ tipo: 'firma', valor: 'F', ...FALLBACK_GEOMETRY }]);
    expect(out.captures).toHaveLength(1);
  });

  it('sin lienzo o vacío, nada', () => {
    expect(collectSignatures([], false, () => null)).toEqual({ elements: [], captures: [] });
  });
});

describe('buildSignaturePayload', () => {
  const patient: SlotDef = { order: 1, role: 'PATIENT', fieldIds: ['a'], required: true };
  const identity: SignerIdentity = { role: 'PATIENT', name: ' Ana  Pérez ', idType: 'NINGUNO', idNumber: '', method: 'CONOCIDO', relation: '' };
  const base = {
    document: { version: 3, signNonce: 'n1' },
    elements: [],
    captures: [],
    documentSha256: 'abc',
    toIdentify: [patient],
    identities: [identity],
    turns: [],
    signedSlots: [patient],
    numPages: 2,
    rejection: null,
  };

  it('vincula al nonce y al hash del PDF; sin campos opcionales vacíos', () => {
    const payload = buildSignaturePayload(base);
    expect(payload).toEqual({
      elements: [],
      version: 3,
      biometric: null,
      bindingContext: { nonce: 'n1', documentSha256: 'abc' },
      signers: [{ role: 'PATIENT', name: 'Ana Pérez', idType: 'NINGUNO', idNumber: null, method: 'CONOCIDO', relation: null }],
      handoff: [],
    });
  });

  it('sin nonce o sin hash no hay contexto de vinculación', () => {
    expect(buildSignaturePayload({ ...base, document: { version: 3 } }).bindingContext).toBeNull();
    expect(buildSignaturePayload({ ...base, documentSha256: null }).bindingContext).toBeNull();
  });

  it('añade justificación, aviso de privacidad y negativa cuando los hay', () => {
    const payload = buildSignaturePayload({
      ...base,
      justification: 'Sin lápiz en planta',
      privacyNoticeSha256: 'p1',
      rejection: { role: 'PATIENT', reason: ' no ', willSign: false },
    });
    expect(payload.evidenceJustification).toBe('Sin lápiz en planta');
    expect(payload.privacyNoticeSha256).toBe('p1');
    expect(payload.consentDecision).toEqual({ decision: 'REJECTED', role: 'PATIENT', reason: 'no' });
  });
});
