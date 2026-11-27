import fs from 'fs';
import path from 'path';
import { DOC_SIGNER_ROLES, ID_METHODS, ID_TYPES, SIGNER_ROLE_LABEL, deriveSlots, isValidSpanishId } from '../../services/signer-slots';
import { FIELD_TYPES, SIGNATURE_FIELD_TYPES } from '../../services/template-fields';
import { REJECTING_ROLES, REJECTION_REASON_MAX, REJECTION_REASON_MIN } from '../../services/consent-decision';
import { JUSTIFICATION_MAX, JUSTIFICATION_MIN } from '../../services/evidence-policy';
import { N2_MIN_SAMPLE_RATE_HZ, N2_MIN_SAMPLES, classifyEvidence, evidenceLine, type EvidenceSummary } from '../../services/evidence-level';
import { BINDING_PREFIX, bindingAad, signatureHashes, type BiometricBinding } from '../../services/biometric-binding';

/**
 * AUDITORIA fase 9 (DUP-8): el backend cumple las reglas compartidas con la tablet y el custodio
 * (shared/contract-vectors.json). La tablet y el custodio tienen un test equivalente sobre el mismo archivo.
 */
const V = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../shared/contract-vectors.json'), 'utf8'));
const SPANISH_IDS: Array<{ type: 'DNI' | 'NIE'; value: string; valid: boolean }> = V.spanishIds;
const EVIDENCE: Array<{ summary: EvidenceSummary; level: string; line: string }> = V.evidence;

describe('Contrato compartido (shared/contract-vectors.json) · backend', () => {
  it('constantes', () => {
    const c = V.constants;
    expect(DOC_SIGNER_ROLES).toEqual(c.docSignerRoles);
    expect(SIGNER_ROLE_LABEL).toEqual(c.signerRoleLabels);
    expect(ID_TYPES).toEqual(c.idTypes);
    expect(ID_METHODS).toEqual(c.idMethods);
    expect(FIELD_TYPES).toEqual(c.fieldTypes);
    expect(SIGNATURE_FIELD_TYPES).toEqual(c.signatureFieldTypes);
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

  it('hash de las imágenes de firma', () => {
    for (const { elements, hashes } of V.signatureHashes) expect(signatureHashes(elements)).toEqual(hashes);
  });

  it('firmantes de la plantilla', () => {
    for (const { fields, slots } of V.deriveSlots) expect(deriveSlots(JSON.stringify(fields)).slots).toEqual(slots);
    const d = V.deriveSlotsWithoutSignatureFields;
    expect(deriveSlots(JSON.stringify(d.fields)).slots).toEqual([{ ...d.slotWithoutRequired, required: d.backendRequired }]);
  });
});
