import '../test-db';
import { toJson } from '../../lib/json-column';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { removeTestDb } from '../test-db';
import { api, deviceTokenOf, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { TsaService } from '../../services/tsa.service';
import { composeEngineElements, formatSignDate, validateTemplateFields } from '../../services/template-fields';
import type { ResolvedSlot } from '../../services/signer-slots';
import type { SignatureElement } from '../../types/signature';

jest.mock('../../services/tsa.service', () => ({
  TsaService: { flattenAndSignPdf: jest.fn() },
}));
const flatten = TsaService.flattenAndSignPdf as jest.Mock;

function thrown(fn: () => unknown): { message: string; code?: string } {
  try { fn(); } catch (e) { return e as { message: string; code?: string }; }
  throw new Error('debía lanzar');
}

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const g = (x: number, y: number, page = 1) => ({ x, y, width: 100, height: 30, page });
const FIELDS = [
  { id: 'firma-p', type: 'firma', signerRole: 'PATIENT', ...g(10, 700) },
  { id: 'ini-p', type: 'iniciales', signerRole: 'PATIENT', ...g(500, 800, 2) },
  { id: 'firma-m', type: 'firma', signerRole: 'PROFESSIONAL', ...g(300, 700) },
  { id: 'alergias', type: 'texto', label: 'Alergias', required: true, ...g(10, 100) },
  { id: 'peso', type: 'numero', label: 'Peso (kg)', min: 1, max: 300, ...g(10, 150) },
  { id: 'anestesia', type: 'desplegable', label: 'Anestesia', options: ['General', 'Local'], required: true, ...g(10, 200) },
  { id: 'leido', type: 'checkbox', label: 'He leído', required: true, ...g(10, 250) },
  { id: 'trans-si', type: 'radio', group: 'transfusion', value: 'Sí', required: true, ...g(10, 300) },
  { id: 'trans-no', type: 'radio', group: 'transfusion', value: 'No', required: true, ...g(60, 300) },
  { id: 'fecha', type: 'fecha', ...g(10, 650) },
  { id: 'nombre-p', type: 'nombre', signerRole: 'PATIENT', ...g(10, 680) },
  { id: 'nombre-m', type: 'nombre', signerRole: 'PROFESSIONAL', ...g(300, 680) },
];
const SCHEMA = JSON.stringify(FIELDS);

const el = (campoId: string, tipo: SignatureElement['tipo'], valor: string): SignatureElement =>
  ({ tipo, valor, x: 999, y: 999, width: 1, height: 1, pagina: 9, campoId }); // geometría falsa: debe ignorarse
const VALID: SignatureElement[] = [
  el('firma-p', 'firma', PNG), el('ini-p', 'firma', PNG), el('firma-m', 'firma', PNG),
  el('alergias', 'texto', ' Penicilina '), el('peso', 'texto', '72,5'), el('anestesia', 'texto', 'Local'),
  el('leido', 'checkbox', 'true'), el('trans-si', 'checkbox', 'false'), el('trans-no', 'checkbox', 'true'),
];
const SIGNERS = [
  { role: 'PATIENT', status: 'SIGNED', identity: { name: 'Ana García' } },
  { role: 'PROFESSIONAL', status: 'SIGNED', identity: null },
] as unknown as ResolvedSlot[];
const NOW = new Date('2026-11-26T23:30:00Z'); // ya es 27 en Madrid
const ctx = { now: NOW, signers: SIGNERS, professionalName: 'Dra. Ruiz' };

describe('B2 · campos de la plantilla', () => {
  it('valida la plantilla al guardarla', () => {
    expect(validateTemplateFields(SCHEMA)).toBeNull();
    const bad = (patch: Record<string, unknown>) => validateTemplateFields(JSON.stringify([{ id: 'a', type: 'texto', ...g(1, 1), ...patch }]));
    expect(bad({ type: 'video' })).toMatch(/Tipo de campo no válido/);
    expect(bad({ page: 0 })).toMatch(/página no válida/);
    expect(bad({ width: -1 })).toMatch(/posición o tamaño/);
    expect(bad({ type: 'desplegable', options: [] })).toMatch(/desplegable necesita/);
    expect(bad({ type: 'radio', value: 'x' })).toMatch(/necesita un grupo/);
    expect(bad({ type: 'nombre' })).toMatch(/de qué firmante/);
    expect(bad({ type: 'numero', min: 5, max: 1 })).toMatch(/mínimo es mayor/);
    expect(validateTemplateFields(JSON.stringify([{ id: 'a', type: 'texto', ...g(1, 1) }, { id: 'a', type: 'texto', ...g(1, 1) }]))).toMatch(/repetido/);
    expect(validateTemplateFields(JSON.stringify([
      { id: 'a', type: 'radio', group: 'g', value: 'Sí', ...g(1, 1) }, { id: 'b', type: 'radio', group: 'g', value: 'Sí', ...g(1, 1) },
    ]))).toMatch(/dos opciones con el valor/);
  });

  it('la fecha es la del centro (Europe/Madrid)', () => {
    expect(formatSignDate(NOW)).toBe('27/11/2026');
  });

  it('compone los elementos con la geometría de la PLANTILLA, la fecha y los nombres del servidor', () => {
    const out = composeEngineElements(SCHEMA, VALID, ctx);
    const by = (id: string) => out.find(e => e.campoId === id);
    // Las firmas, en el orden de envío y con la posición de la plantilla
    expect(out.slice(0, 3).map(e => [e.campoId, e.tipo, e.x, e.y, e.pagina])).toEqual([
      ['firma-p', 'firma', 10, 700, 1], ['ini-p', 'firma', 500, 800, 2], ['firma-m', 'firma', 300, 700, 1],
    ]);
    expect(out.every(e => e.x !== 999 && e.pagina !== 9)).toBe(true);
    expect(by('alergias')).toMatchObject({ tipo: 'texto', valor: 'Penicilina' });
    expect(by('peso')?.valor).toBe('72,5');
    expect(by('anestesia')?.valor).toBe('Local');
    expect(by('trans-no')).toMatchObject({ tipo: 'checkbox', valor: 'true' });
    expect(by('fecha')).toMatchObject({ tipo: 'texto', valor: '27/11/2026' });
    expect(by('nombre-p')?.valor).toBe('Ana García');
    expect(by('nombre-m')?.valor).toBe('Dra. Ruiz');
  });

  it('sin plantilla o con una tablet anterior (sin campoId) los elementos pasan tal cual', () => {
    const legacy = [{ tipo: 'firma' as const, valor: PNG, x: 1, y: 2, width: 3, height: 4, pagina: 1 }];
    expect(composeEngineElements(null, legacy, ctx)).toBe(legacy);
    expect(composeEngineElements(SCHEMA, legacy, ctx)).toBe(legacy);
  });

  it.each<[string, SignatureElement[], RegExp]>([
    ['un campo obligatorio vacío', VALID.filter(e => e.campoId !== 'alergias'), /Complete «Alergias»/],
    ['un número no numérico', VALID.map(e => (e.campoId === 'peso' ? { ...e, valor: 'mucho' } : e)), /debe ser un número/],
    ['un número fuera de rango', VALID.map(e => (e.campoId === 'peso' ? { ...e, valor: '500' } : e)), /entre 1 y 300/],
    ['una opción inexistente', VALID.map(e => (e.campoId === 'anestesia' ? { ...e, valor: 'Raquídea' } : e)), /opción no existe/],
    ['la casilla obligatoria sin marcar', VALID.map(e => (e.campoId === 'leido' ? { ...e, valor: 'false' } : e)), /Debe marcar «He leído»/],
    ['dos opciones del mismo grupo', VALID.map(e => (e.campoId === 'trans-si' ? { ...e, valor: 'true' } : e)), /solo se puede marcar una/],
    ['ninguna opción de un grupo obligatorio', VALID.map(e => (e.campoId === 'trans-no' ? { ...e, valor: 'false' } : e)), /Elija una opción del grupo/],
    ['un valor para un campo del sistema', [...VALID, el('fecha', 'texto', '01/01/2000')], /lo rellena el sistema/],
    ['un campo que no existe', [...VALID, el('inventado', 'texto', 'x')], /no existe en la plantilla/],
    ['texto en un campo de firma', VALID.map(e => (e.campoId === 'firma-p' ? { ...e, tipo: 'texto' as const } : e)), /no admite ese tipo/],
  ])('rechaza %s', (_name, elements, message) => {
    expect(thrown(() => composeEngineElements(SCHEMA, elements, ctx)).message).toMatch(message);
  });

  it('el nombre de un firmante que no firmó no se escribe', () => {
    const out = composeEngineElements(SCHEMA, VALID, { ...ctx, signers: [SIGNERS[1]] });
    expect(out.find(e => e.campoId === 'nombre-p')).toBeUndefined();
  });
});

describe('B2 · firma de una plantilla con campos ricos', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let nurse: string;
  let tablet: string;

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-B2', pin: '5791' });
    nurse = await sessionFor(t.tenant, t.password, 'ENF-B2', '5791');
    tablet = deviceTokenOf(nurse);
  });
  beforeEach(() => {
    flatten.mockReset();
    flatten.mockResolvedValue({ pdf: Buffer.from('%PDF-1.4 firmado'), timestamp: 'STAMPED' });
  });
  afterAll(async () => {
    fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
    await prisma.$disconnect(); removeTestDb();
  });

  const signDoc = async (elements: SignatureElement[]) => {
    const template = await prisma.template.create({ data: { tenantId: t.tenant.id, name: 'Consentimiento completo', schemaJson: toJson(SCHEMA) } });
    const rel = `${t.tenant.id}/pending/b2-${crypto.randomBytes(4).toString('hex')}.pdf`;
    fs.mkdirSync(path.join(process.cwd(), 'uploads', path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(process.cwd(), 'uploads', rel), MINIMAL_PDF);
    const doc = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'f.pdf', pdfFilePath: rel, templateId: template.id } });
    const claim = await api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', tablet).send({});
    const res = await api().post(`/api/documents/${doc.id}/sign`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`)
      .set('X-Device-Token', tablet).send({
        elements, version: claim.body.document.version,
        signers: [{ role: 'PATIENT', name: 'Ana García', idType: 'NINGUNO', method: 'CONOCIDO' }],
      });
    return { id: doc.id, res };
  };

  it('el motor recibe los campos con la geometría de la plantilla, la fecha y los nombres', async () => {
    const { res } = await signDoc(VALID);
    expect(res.status).toBe(200);
    const sent = flatten.mock.calls[0][3] as SignatureElement[];
    expect(sent.find(e => e.campoId === 'firma-p')).toMatchObject({ x: 10, y: 700, pagina: 1 });
    expect(sent.find(e => e.campoId === 'nombre-p')?.valor).toBe('Ana García');
    expect(sent.find(e => e.campoId === 'nombre-m')?.valor).toBe('U nurse');
    expect(sent.find(e => e.campoId === 'fecha')?.valor).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
    // Las iniciales cuentan como firma del paciente (B1)
    const patient = await prisma.signatureSlot.findFirstOrThrow({ where: { role: 'PATIENT', tenantId: t.tenant.id } });
    expect(patient.fieldNumbers).toBe('1,2');
  });

  it('un campo obligatorio sin rellenar no llega al motor y el documento sigue bloqueado', async () => {
    const { id, res } = await signDoc(VALID.filter(e => e.campoId !== 'leido'));
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('FIELD_REQUIRED');
    expect(flatten).not.toHaveBeenCalled();
    expect((await prisma.document.findUniqueOrThrow({ where: { id } })).status).toBe('PROCESSING');
  });
});
