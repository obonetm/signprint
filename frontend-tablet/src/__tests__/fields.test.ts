import { describe, expect, it } from 'vitest';
import { buildValueElements, selectRadio, validateFieldValues, type FieldDef } from '../features/signatures/fields';
import { parseOptions } from '../components/admin/FieldProperties';
import { deriveSlots } from '../features/signatures/signers';

const g = { x: 1, y: 2, width: 3, height: 4, page: 1 };
const FIELDS: FieldDef[] = [
  { id: 'firma', type: 'firma', ...g },
  { id: 'alergias', type: 'texto', label: 'Alergias', required: true, ...g },
  { id: 'peso', type: 'numero', label: 'Peso', min: 1, max: 300, ...g },
  { id: 'anestesia', type: 'desplegable', label: 'Anestesia', options: ['General', 'Local'], ...g },
  { id: 'leido', type: 'checkbox', label: 'He leído', required: true, ...g },
  { id: 'si', type: 'radio', group: 'tx', value: 'Sí', required: true, ...g },
  { id: 'no', type: 'radio', group: 'tx', value: 'No', ...g },
  { id: 'fecha', type: 'fecha', ...g },
];
const OK = { alergias: 'Ninguna', peso: '70', anestesia: 'Local', leido: true, si: false, no: true };

describe('campos de la plantilla en la tablet (B2)', () => {
  it('mismas reglas que el servidor (b2-template-fields.test.ts)', () => {
    expect(validateFieldValues(FIELDS, OK)).toBeNull();
    expect(validateFieldValues(FIELDS, { ...OK, alergias: '  ' })).toMatch(/Complete «Alergias»/);
    expect(validateFieldValues(FIELDS, { ...OK, peso: 'x' })).toMatch(/debe ser un número/);
    expect(validateFieldValues(FIELDS, { ...OK, peso: '301' })).toMatch(/entre 1 y 300/);
    expect(validateFieldValues(FIELDS, { ...OK, anestesia: 'Otra' })).toMatch(/opción no válida/);
    expect(validateFieldValues(FIELDS, { ...OK, leido: false })).toMatch(/Debe marcar «He leído»/);
    expect(validateFieldValues(FIELDS, { ...OK, no: false })).toMatch(/grupo tx/);
    expect(validateFieldValues(FIELDS, { ...OK, si: true })).toMatch(/solo se puede marcar una/);
  });

  it('envía solo valores (ni firmas ni campos del sistema), con su campo', () => {
    const out = buildValueElements(FIELDS, OK);
    expect(out.map(e => [e.campoId, e.tipo, e.valor])).toEqual([
      ['alergias', 'texto', 'Ninguna'], ['peso', 'texto', '70'], ['anestesia', 'texto', 'Local'],
      ['leido', 'checkbox', 'true'], ['si', 'checkbox', 'false'], ['no', 'checkbox', 'true'],
    ]);
  });

  it('elegir una opción desmarca las demás del grupo', () => {
    expect(selectRadio(FIELDS, { si: false, no: true }, FIELDS[5])).toEqual({ si: true, no: false });
  });

  it('las iniciales son del firmante de su rol', () => {
    expect(deriveSlots([{ id: 'f', type: 'firma' }, { id: 'i', type: 'iniciales' }])).toEqual([{ order: 1, role: 'PATIENT', fieldIds: ['f', 'i'], required: true }]);
  });

  it('las opciones del desplegable se escriben una por línea', () => {
    expect(parseOptions('General\n Local \n\nSedación; Ninguna')).toEqual(['General', 'Local', 'Sedación', 'Ninguna']);
  });
});
