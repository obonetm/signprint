import '../test-db';
import { toJson } from '../../lib/json-column';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { removeTestDb } from '../test-db';
import { api, deviceTokenOf, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { TsaService } from '../../services/tsa.service';
import type { EvidenceRecord } from '../../services/evidence-sheet';
import { purgeExpiredDocuments } from '../../services/cron.service';
import { deriveSlots, isValidSpanishId, maskId, parseIdentity, resolveSigners } from '../../services/signer-slots';

jest.mock('../../services/tsa.service', () => ({
  TsaService: { flattenAndSignPdf: jest.fn() },
}));
const flatten = TsaService.flattenAndSignPdf as jest.Mock;

/** Error que lanza `fn` (falla si no lanza). */
function thrown(fn: () => unknown): { message: string; code?: string } {
  try { fn(); } catch (e) { return e as { message: string; code?: string }; }
  throw new Error('debía lanzar');
}

const PATIENT = { role: 'PATIENT', name: '  Ana   García López ', idType: 'DNI', idNumber: '12.345.678-z', method: 'DOCUMENTO' };
const SCHEMA = JSON.stringify([
  { id: 'f1', type: 'firma', signerRole: 'PATIENT', x: 10, y: 10, width: 100, height: 40, page: 1 },
  { id: 't1', type: 'texto', x: 10, y: 60, width: 100, height: 20, page: 1 },
  { id: 'f2', type: 'firma', signerRole: 'PROFESSIONAL', x: 10, y: 90, width: 100, height: 40, page: 1 },
  { id: 'f3', type: 'firma', signerRole: 'WITNESS', signerOptional: true, x: 10, y: 140, width: 100, height: 40, page: 1 },
]);

describe('B1 · reglas de firmantes', () => {
  it('agrupa las firmas por rol en orden de aparición; sin roles, un único firmante paciente', () => {
    expect(deriveSlots(SCHEMA)).toEqual({
      explicitRoles: true,
      slots: [
        { order: 1, role: 'PATIENT', fieldIds: ['f1'], required: true },
        { order: 2, role: 'PROFESSIONAL', fieldIds: ['f2'], required: true },
        { order: 3, role: 'WITNESS', fieldIds: ['f3'], required: false },
      ],
    });
    expect(deriveSlots(JSON.stringify([{ id: 'a', type: 'firma' }, { id: 'b', type: 'firma' }])))
      .toEqual({ explicitRoles: false, slots: [{ order: 1, role: 'PATIENT', fieldIds: ['a', 'b'], required: true }] });
    expect(deriveSlots(null).slots).toEqual([{ order: 1, role: 'PATIENT', fieldIds: [], required: false }]);
  });

  it('valida DNI y NIE con su letra de control', () => {
    expect(isValidSpanishId('DNI', '12345678Z')).toBe(true);
    expect(isValidSpanishId('DNI', '12345678A')).toBe(false);
    expect(isValidSpanishId('NIE', 'X1234567L')).toBe(true);
    expect(isValidSpanishId('NIE', 'X1234567A')).toBe(false);
  });

  it('normaliza la identidad y explica qué falta', () => {
    expect(parseIdentity(PATIENT, 'PATIENT')).toEqual({ name: 'Ana García López', idType: 'DNI', idNumber: '12345678Z', method: 'DOCUMENTO', relation: null });
    expect(thrown(() => parseIdentity({ ...PATIENT, idNumber: '12345678A' }, 'PATIENT')).message).toMatch(/DNI no es válido/);
    expect(thrown(() => parseIdentity({ ...PATIENT, name: 'A' }, 'PATIENT')).code).toBe('SIGNER_IDENTITY_INVALID');
    expect(thrown(() => parseIdentity({ ...PATIENT, idType: 'NINGUNO' }, 'PATIENT')).message).toMatch(/indique cuál/);
    expect(thrown(() => parseIdentity({ ...PATIENT, method: 'OTRO' }, 'PATIENT')).message).toMatch(/cómo se le ha identificado/);
    expect(thrown(() => parseIdentity(PATIENT, 'REPRESENTATIVE')).message).toMatch(/relación con el paciente/);
    expect(parseIdentity({ ...PATIENT, idType: 'NINGUNO', method: 'CONOCIDO' }, 'WITNESS').idNumber).toBeNull();
  });

  it('asigna las firmas a cada firmante y exige las obligatorias completas', () => {
    const def = deriveSlots(SCHEMA);
    const slots = resolveSigners(def, ['f1', 'f2'], [PATIENT], 'ENF-1', ['N2', 'N1']);
    expect(slots.map(s => [s.role, s.status, s.fieldNumbers, s.evidenceLevel])).toEqual([
      ['PATIENT', 'SIGNED', [1], 'N2'], ['PROFESSIONAL', 'SIGNED', [2], 'N1'], ['WITNESS', 'NOT_SIGNED', [], null],
    ]);
    expect(slots[1].operatorId).toBe('ENF-1');
    expect(slots[0].identity?.idNumber).toBe('12345678Z');

    expect(thrown(() => resolveSigners(def, ['f1'], [PATIENT], 'ENF-1')).code).toBe('SIGNATURE_MISSING');
    expect(thrown(() => resolveSigners(def, ['f1', 'f2', 'zz'], [PATIENT], 'ENF-1')).code).toBe('SIGNATURE_FIELD_UNKNOWN');
    expect(thrown(() => resolveSigners(def, ['f1', 'f2'], [], 'ENF-1')).code).toBe('SIGNER_IDENTITY_REQUIRED');
    expect(thrown(() => resolveSigners(def, [undefined, undefined], undefined, 'ENF-1')).code).toBe('SIGNATURE_FIELD_REQUIRED');
    // El testigo, si firma, también se identifica
    expect(thrown(() => resolveSigners(def, ['f1', 'f2', 'f3'], [PATIENT], 'ENF-1')).message).toMatch(/Testigo/);
  });

  it('un firmante con dos campos debe firmar los dos', () => {
    const def = deriveSlots(JSON.stringify([{ id: 'a', type: 'firma', signerRole: 'PATIENT' }, { id: 'b', type: 'firma', signerRole: 'PATIENT' }]));
    expect(thrown(() => resolveSigners(def, ['a'], [PATIENT], 'ENF-1')).message).toMatch(/incompleta/);
    expect(resolveSigners(def, ['a', 'b'], [PATIENT], 'ENF-1')[0].fieldNumbers).toEqual([1, 2]);
  });

  it('clientes anteriores a B1 con plantilla sin roles siguen firmando, sin identidad registrada', () => {
    const def = deriveSlots(JSON.stringify([{ id: 'a', type: 'firma' }]));
    const [slot] = resolveSigners(def, [undefined], undefined, 'ENF-1');
    expect(slot).toMatchObject({ role: 'PATIENT', status: 'SIGNED', identity: null, fieldNumbers: [1] });
  });

  it('enmascara el número de documento salvo los 4 últimos caracteres', () => {
    expect(maskId('12345678Z')).toBe('*****678Z');
    expect(maskId('AB1')).toBe('***');
    expect(maskId(null)).toBeNull();
  });
});

describe('B1 · firma con varios firmantes', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let nurse: string;
  let tablet: string;
  let templateId: string;

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-B1', pin: '4682' });
    nurse = await sessionFor(t.tenant, t.password, 'ENF-B1', '4682');
    tablet = deviceTokenOf(nurse);
    templateId = (await prisma.template.create({ data: { tenantId: t.tenant.id, name: 'Consentimiento con testigo', schemaJson: toJson(SCHEMA) } })).id;
  });
  beforeEach(() => {
    flatten.mockReset();
    flatten.mockResolvedValue({ pdf: Buffer.from('%PDF-1.4 firmado'), timestamp: 'STAMPED' });
  });
  afterAll(async () => {
    fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
    await prisma.$disconnect(); removeTestDb();
  });

  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const firma = (campoId: string | undefined, y: number) => ({ tipo: 'firma', valor: PNG, x: 10, y, width: 100, height: 40, pagina: 1, ...(campoId ? { campoId } : {}) });

  const signDoc = async (body: Record<string, unknown>) => {
    const rel = `${t.tenant.id}/pending/b1-${crypto.randomBytes(4).toString('hex')}.pdf`;
    fs.mkdirSync(path.join(process.cwd(), 'uploads', path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(process.cwd(), 'uploads', rel), MINIMAL_PDF);
    const doc = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'f.pdf', pdfFilePath: rel, templateId } });
    const claim = await api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', tablet).send({});
    const res = await api().post(`/api/documents/${doc.id}/sign`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`)
      .set('X-Device-Token', tablet).send({ version: claim.body.document.version, ...body });
    return { id: doc.id, res };
  };

  it('registra cada firmante con su identificación; la hoja lleva el documento enmascarado', async () => {
    const { id, res } = await signDoc({ elements: [firma('f1', 10), firma('f2', 90)], signers: [PATIENT] });
    expect(res.status).toBe(200);

    const slots = await prisma.signatureSlot.findMany({ where: { documentId: id }, orderBy: { order: 'asc' } });
    expect(slots.map(s => [s.role, s.status, s.fieldNumbers])).toEqual([['PATIENT', 'SIGNED', '1'], ['PROFESSIONAL', 'SIGNED', '2'], ['WITNESS', 'NOT_SIGNED', '']]);
    expect(slots[0]).toMatchObject({ signerName: 'Ana García López', signerIdType: 'DNI', signerIdNumber: '12345678Z', identificationMethod: 'DOCUMENTO' });
    expect(slots[1]).toMatchObject({ operatorId: 'ENF-B1', signerName: null });

    const evidence = flatten.mock.calls[0][6] as EvidenceRecord;
    expect(evidence.signers[0]).toMatchObject({ roleLabel: 'Paciente', name: 'Ana García López', idNumberMasked: '*****678Z', method: 'DOCUMENTO', fields: [1] });
    expect(evidence.signers[1]).toMatchObject({ role: 'PROFESSIONAL', name: 'U nurse', method: 'SESION', operatorId: 'ENF-B1' });
    expect(JSON.stringify(evidence)).not.toContain('12345678Z');

    const signed = await prisma.auditLog.findFirstOrThrow({ where: { documentId: id, eventType: 'DOCUMENT_SIGNED' } });
    expect(signed.description).toContain('Firmantes: Paciente (identificado: documento); Profesional responsable (sesión de ENF-B1); Testigo (opcional, no firmó).');
    expect(signed.description).not.toContain('García');
  });

  it('sin identificar al paciente no se firma (y el documento sigue bloqueado)', async () => {
    const { id, res } = await signDoc({ elements: [firma('f1', 10), firma('f2', 90)], signers: [] });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('SIGNER_IDENTITY_REQUIRED');
    expect((await prisma.document.findUniqueOrThrow({ where: { id } })).status).toBe('PROCESSING');
    expect(await prisma.signatureSlot.count({ where: { documentId: id } })).toBe(0);
  });

  it('falta la firma del profesional → 422; una tablet sin campos en las firmas → 422', async () => {
    expect((await signDoc({ elements: [firma('f1', 10)], signers: [PATIENT] })).res.body.code).toBe('SIGNATURE_MISSING');
    expect((await signDoc({ elements: [firma(undefined, 10), firma(undefined, 90)], signers: [PATIENT] })).res.body.code).toBe('SIGNATURE_FIELD_REQUIRED');
  });

  it('la purga RGPD anonimiza la identificación de los firmantes', async () => {
    const { id } = await signDoc({ elements: [firma('f1', 10), firma('f2', 90)], signers: [PATIENT] });
    const future = new Date();
    future.setFullYear(future.getFullYear() + 10);
    await purgeExpiredDocuments(future);
    const patient = await prisma.signatureSlot.findFirstOrThrow({ where: { documentId: id, role: 'PATIENT' } });
    expect(patient).toMatchObject({ signerName: '[PURGED]', signerIdNumber: null, relation: null });
  });

  it('la API de plantillas rechaza un rol de firmante desconocido', async () => {
    const it_ = await makeUser(t.tenant.id, 'IT', { operatorId: 'IT-B1', pin: '8246' });
    const itToken = await sessionFor(t.tenant, t.password, it_.user.operatorId, it_.pin);
    const res = await api().post('/api/templates').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${itToken}`)
      .send({ name: 'Mala', schemaJson: JSON.stringify([{ id: 'f', type: 'firma', signerRole: 'VECINO' }]) });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Rol de firmante no válido/);
  });
});
