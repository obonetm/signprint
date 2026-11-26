import { describe, expect, it } from 'vitest';
import { deriveSlots, identityError, isValidSpanishId, patientPrefill, toSignerPayload, type SignerIdentity } from '../features/signatures/signers';
import { fieldCaption } from '../features/signatures/components/DocumentOverlayLayer';

const base = { x: 0, y: 0, width: 10, height: 10, page: 1 };
const patient: SignerIdentity = { role: 'PATIENT', name: 'Ana García', idType: 'DNI', idNumber: '12345678z', method: 'DOCUMENTO', relation: '' };

describe('firmantes en la tablet (B1)', () => {
  it('agrupa por rol igual que el servidor (b1-signers.test.ts)', () => {
    expect(deriveSlots([
      { id: 'f1', type: 'firma', signerRole: 'PATIENT' },
      { id: 't1', type: 'texto' },
      { id: 'f2', type: 'firma', signerRole: 'PROFESSIONAL' },
      { id: 'f3', type: 'firma', signerRole: 'WITNESS', signerOptional: true },
    ])).toEqual([
      { order: 1, role: 'PATIENT', fieldIds: ['f1'], required: true },
      { order: 2, role: 'PROFESSIONAL', fieldIds: ['f2'], required: true },
      { order: 3, role: 'WITNESS', fieldIds: ['f3'], required: false },
    ]);
    expect(deriveSlots([{ id: 'a', type: 'firma' }, { id: 'b', type: 'firma' }])).toEqual([{ order: 1, role: 'PATIENT', fieldIds: ['a', 'b'], required: true }]);
  });

  it('mismas reglas de identificación que el servidor', () => {
    expect(isValidSpanishId('DNI', '12345678Z')).toBe(true);
    expect(isValidSpanishId('NIE', 'X1234567L')).toBe(true);
    expect(identityError(patient)).toBeNull();
    expect(identityError({ ...patient, idNumber: '12345678A' })).toMatch(/DNI no es válido/);
    expect(identityError({ ...patient, idType: 'NINGUNO' })).toMatch(/indique cuál/);
    expect(identityError({ ...patient, role: 'REPRESENTATIVE' })).toMatch(/relación/);
    expect(identityError({ ...patient, name: ' ' })).toMatch(/nombre/);
  });

  it('el cuerpo para el servidor va normalizado', () => {
    expect(toSignerPayload({ ...patient, name: ' Ana   García ', idNumber: '12.345.678-z' }))
      .toEqual({ role: 'PATIENT', name: 'Ana García', idType: 'DNI', idNumber: '12345678Z', method: 'DOCUMENTO', relation: null });
    expect(toSignerPayload({ ...patient, idType: 'NINGUNO', method: 'CONOCIDO' }).idNumber).toBeNull();
  });

  it('propone los datos del paciente extraídos del PDF', () => {
    expect(patientPrefill(JSON.stringify({ DNI: '12345678Z', NOMBRE: 'ANA', APELLIDO1: 'GARCIA', APELLIDO2: 'LOPEZ' })))
      .toEqual({ name: 'ANA GARCIA LOPEZ', idType: 'DNI', idNumber: '12345678Z' });
    expect(patientPrefill(JSON.stringify({ DNI: 'X1234567L' })).idType).toBe('NIE');
    expect(patientPrefill(null)).toEqual({ name: '', idType: 'DNI', idNumber: '' });
    expect(patientPrefill('{roto')).toEqual({ name: '', idType: 'DNI', idNumber: '' });
  });

  it('la etiqueta del campo dice quién firma', () => {
    expect(fieldCaption({ id: 'f', type: 'firma', ...base })).toBe('Paciente');
    expect(fieldCaption({ id: 'f', type: 'firma', ...base, signerRole: 'WITNESS', signerOptional: true })).toBe('Testigo · opcional');
    expect(fieldCaption({ id: 'f', type: 'firma', ...base, signerRole: 'PROFESSIONAL', minEvidenceLevel: 'N2' })).toBe('Profesional responsable · con lápiz');
  });
});
