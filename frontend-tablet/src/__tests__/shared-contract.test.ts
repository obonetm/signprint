import { describe, expect, it } from 'vitest';
import { DOC_SIGNER_ROLES, ID_METHODS, ID_TYPES, SIGNER_ROLE_LABEL, deriveSlots, isValidSpanishId, type SignatureFieldDef } from '../features/signatures/signers';
import { FIELD_TYPES, isSignatureType } from '../features/signatures/fields';
import { REJECTING_ROLES, REJECTION_REASON_MAX, REJECTION_REASON_MIN } from '../features/signatures/consent';
import { JUSTIFICATION_MAX, JUSTIFICATION_MIN, N2_MIN_SAMPLE_RATE_HZ, N2_MIN_SAMPLES, classifyEvidence, evidenceLine, type EvidenceSummary } from '../features/signatures/biometrics/evidence';
import { BINDING_PREFIX, bindingAad, signatureHashes, type BiometricBinding } from '../features/signatures/biometrics/binding';
import { PDF_DISPLAY_MARGIN, PDF_DISPLAY_MAX_WIDTH, TEMPLATE_CANVAS_WIDTH, pdfDisplayWidth } from '../features/signatures/geometry';

/**
 * AUDITORIA fase 9 (DUP-8): la tablet cumple las reglas compartidas con el servidor y el custodio
 * (shared/contract-vectors.json). El backend y el custodio tienen un test equivalente sobre el mismo archivo.
 */
// Con import.meta.glob lo resuelve Vite al ejecutar el test: `tsc` (también en la imagen Docker, cuyo contexto es
// solo frontend-tablet/) no necesita encontrar el archivo, que está fuera de esta carpeta
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- estructura definida por el propio JSON
const V = Object.values(import.meta.glob('../../../shared/contract-vectors.json', { eager: true, import: 'default' }))[0] as any;
if (!V) throw new Error('No se encuentra shared/contract-vectors.json');
const SPANISH_IDS = V.spanishIds as Array<{ type: 'DNI' | 'NIE'; value: string; valid: boolean }>;
const EVIDENCE = V.evidence as Array<{ summary: EvidenceSummary; level: string; line: string }>;

describe('Contrato compartido (shared/contract-vectors.json) · tablet', () => {
  it('constantes', () => {
    const c = V.constants;
    expect(DOC_SIGNER_ROLES).toEqual(c.docSignerRoles);
    expect(SIGNER_ROLE_LABEL).toEqual(c.signerRoleLabels);
    expect(ID_TYPES).toEqual(c.idTypes);
    expect(ID_METHODS).toEqual(c.idMethods);
    expect(FIELD_TYPES).toEqual(c.fieldTypes);
    expect(FIELD_TYPES.filter(isSignatureType)).toEqual(c.signatureFieldTypes);
    expect(REJECTING_ROLES).toEqual(c.rejectingRoles);
    expect({ min: REJECTION_REASON_MIN, max: REJECTION_REASON_MAX }).toEqual(c.rejectionReason);
    expect({ min: JUSTIFICATION_MIN, max: JUSTIFICATION_MAX }).toEqual(c.justification);
    expect({ minSampleRateHz: N2_MIN_SAMPLE_RATE_HZ, minSamples: N2_MIN_SAMPLES }).toEqual(c.n2);
    expect(BINDING_PREFIX).toBe(c.bindingPrefix);
  });

  it.each(SPANISH_IDS)('DNI/NIE $type $value → $valid', ({ type, value, valid }) => {
    expect(isValidSpanishId(type, value)).toBe(valid);
  });

  it.each(EVIDENCE)('evidencia $line → $level', ({ summary, level, line }) => {
    expect(classifyEvidence(summary)).toBe(level);
    expect(evidenceLine(summary)).toBe(line);
  });

  it('AAD del vector biométrico', () => {
    for (const { binding, aad } of V.bindingAad) expect(bindingAad(binding as BiometricBinding)).toBe(aad);
  });

  it('hash de las imágenes de firma', async () => {
    for (const { elements, hashes } of V.signatureHashes) expect(await signatureHashes(elements)).toEqual(hashes);
  });

  it('geometría del lienzo de firma', () => {
    const g = V.geometry;
    expect({ templateCanvasWidth: TEMPLATE_CANVAS_WIDTH, displayMaxWidth: PDF_DISPLAY_MAX_WIDTH, displayMargin: PDF_DISPLAY_MARGIN })
      .toEqual({ templateCanvasWidth: g.templateCanvasWidth, displayMaxWidth: g.displayMaxWidth, displayMargin: g.displayMargin });
    for (const { container, width } of g.displayWidth) expect(pdfDisplayWidth(container)).toBe(width);
  });

  it('firmantes de la plantilla', () => {
    for (const { fields, slots } of V.deriveSlots) expect(deriveSlots(fields as SignatureFieldDef[])).toEqual(slots);
    const d = V.deriveSlotsWithoutSignatureFields;
    expect(deriveSlots(d.fields)).toEqual([{ ...d.slotWithoutRequired, required: d.tabletRequired }]);
  });
});
