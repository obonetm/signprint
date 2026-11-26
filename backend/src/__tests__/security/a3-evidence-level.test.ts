import '../test-db';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { removeTestDb } from '../test-db';
import { api, deviceTokenOf, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { encryptLikeTablet, FINGER_EVIDENCE, PEN_EVIDENCE } from '../biometric-helpers';
import { BiometricKeyService } from '../../services/biometric-key.service';
import { sha256Hex, type BiometricBinding } from '../../services/biometric-binding';
import { classifyEvidence, evidenceLine, type EvidenceSummary } from '../../services/evidence-level';
import { evaluateEvidence, parseFieldPolicies, validateTemplatePolicies } from '../../services/evidence-policy';

jest.mock('../../services/tsa.service', () => ({
  TsaService: { flattenAndSignPdf: jest.fn().mockResolvedValue({ pdf: Buffer.from('%PDF-1.4 firmado'), timestamp: 'STAMPED' }) },
}));

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ELEMENTS = [{ tipo: 'firma', valor: PNG, x: 10, y: 10, width: 100, height: 40, pagina: 1 }];

describe('A3 · clasificador de nivel de evidencia', () => {
  it('lápiz con presión variable y frecuencia suficiente → N2', () => {
    expect(classifyEvidence(PEN_EVIDENCE)).toBe('N2');
  });

  it.each<[string, Partial<EvidenceSummary>]>([
    ['dedo', { pointerTypes: ['touch'] }],
    ['lápiz y dedo mezclados', { pointerTypes: ['pen', 'touch'] }],
    ['ratón', { pointerTypes: ['mouse'] }],
    ['lápiz sin presión variable', { pressureVaries: false }],
    ['frecuencia baja', { sampleRateHz: 30 }],
    ['frecuencia desconocida', { sampleRateHz: null }],
    ['pocas muestras', { sampleCount: 10 }],
  ])('%s → N1', (_name, over) => {
    expect(classifyEvidence({ ...PEN_EVIDENCE, ...over })).toBe('N1');
  });

  it('forma canónica del resumen (idéntica en frontend-tablet/src/__tests__/evidence-level.test.ts)', () => {
    expect(evidenceLine(PEN_EVIDENCE)).toBe('web-pointer|pen|240|240|1|1');
    expect(evidenceLine({ ...FINGER_EVIDENCE, pointerTypes: ['touch', 'pen'], sampleRateHz: null })).toBe('web-pointer|pen+touch|120||0|0');
  });
});

/** Error que lanza `fn` (falla si no lanza). */
function thrown(fn: () => unknown): unknown {
  try { fn(); } catch (e) { return e; }
  throw new Error('debía lanzar');
}

describe('A3 · política de la plantilla', () => {
  const schema = (...firmas: Array<Record<string, unknown>>) =>
    JSON.stringify([{ id: 't', type: 'texto' }, ...firmas.map((f, i) => ({ id: `f${i}`, type: 'firma', ...f }))]);

  it('lee la política de cada firma en orden e ignora valores desconocidos', () => {
    expect(parseFieldPolicies(schema({ minEvidenceLevel: 'N2' }, {}, { minEvidenceLevel: 'N9', allowEvidenceOverride: true })))
      .toEqual([
        { fieldId: 'f0', minEvidenceLevel: 'N2', allowOverride: false },
        { fieldId: 'f1', minEvidenceLevel: null, allowOverride: false },
        { fieldId: 'f2', minEvidenceLevel: null, allowOverride: true },
      ]);
    expect(parseFieldPolicies('no json')).toEqual([]);
    expect(parseFieldPolicies(null)).toEqual([]);
  });

  it('valida la política al guardar la plantilla', () => {
    expect(validateTemplatePolicies(schema({ minEvidenceLevel: 'N2', allowEvidenceOverride: true }))).toBeNull();
    expect(validateTemplatePolicies(schema({ minEvidenceLevel: 'N5' }))).toMatch(/N1, N2 o N3/);
    expect(validateTemplatePolicies(schema({ allowEvidenceOverride: 'sí' }))).toMatch(/verdadero o falso/);
    expect(validateTemplatePolicies(JSON.stringify([{ type: 'texto', minEvidenceLevel: 'N2' }]))).toMatch(/Solo los campos de firma/);
    expect(validateTemplatePolicies('{roto')).toMatch(/JSON/);
  });

  it('sin política no exige nada aunque no haya datos biométricos', () => {
    const d = evaluateEvidence([{ fieldId: 'f0', minEvidenceLevel: null, allowOverride: false }], 1, null, undefined);
    expect(d).toEqual({ fields: [{ field: 1, level: null, required: null, summary: null }], override: null });
  });

  it('un número de firmas distinto del de la plantilla con política → 422', () => {
    expect(thrown(() => evaluateEvidence([{ fieldId: 'f0', minEvidenceLevel: 'N1', allowOverride: false }], 2, [PEN_EVIDENCE, PEN_EVIDENCE], undefined)))
      .toMatchObject({ statusCode: 422, code: 'EVIDENCE_LEVEL_INSUFFICIENT' });
  });

  it('la justificación se sanea y debe tener entre 10 y 500 caracteres', () => {
    const p = [{ fieldId: 'f0', minEvidenceLevel: 'N2' as const, allowOverride: true }];
    expect(thrown(() => evaluateEvidence(p, 1, [FINGER_EVIDENCE], 'corta'))).toMatchObject({ code: 'EVIDENCE_JUSTIFICATION_REQUIRED' });
    expect(thrown(() => evaluateEvidence(p, 1, [FINGER_EVIDENCE], 'x'.repeat(501)))).toMatchObject({ code: 'EVIDENCE_JUSTIFICATION_REQUIRED' });
    const d = evaluateEvidence(p, 1, [FINGER_EVIDENCE], '  sin lápiz\nen la\tplanta  ');
    expect(d.override).toEqual({ fields: [1], reason: 'sin lápiz en la planta' });
  });
});

/** Regresión de A3 contra la API: el servidor aplica la política de la plantilla con el nivel que calcula él. */
describe('A3 · firma con nivel mínimo de evidencia', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let nurse: string;
  let tablet: string;
  let keysDir: string;
  const PDF_SHA = sha256Hex(MINIMAL_PDF);

  beforeAll(async () => {
    keysDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a3-keys-'));
    process.env.BIOMETRIC_KEYS_DIR = keysDir;
    BiometricKeyService.init();
    t = await makeTenant();
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-A3', pin: '2468' });
    nurse = await sessionFor(t.tenant, t.password, 'ENF-A3', '2468');
    tablet = deviceTokenOf(nurse);
  });
  afterAll(async () => {
    fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
    fs.rmSync(keysDir, { recursive: true, force: true });
    await prisma.$disconnect(); removeTestDb();
  });

  /** Documento con plantilla de una firma con la política dada, ya reclamado por la enfermera. */
  const claimedWithPolicy = async (policy: Record<string, unknown>) => {
    const template = await prisma.template.create({
      data: { tenantId: t.tenant.id, name: 'Consentimiento', schemaJson: JSON.stringify([{ id: 'f1', type: 'firma', x: 10, y: 10, width: 100, height: 40, page: 1, ...policy }]) },
    });
    const rel = `${t.tenant.id}/pending/a3-${crypto.randomBytes(4).toString('hex')}.pdf`;
    fs.mkdirSync(path.join(process.cwd(), 'uploads', path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(process.cwd(), 'uploads', rel), MINIMAL_PDF);
    const doc = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'f.pdf', pdfFilePath: rel, templateId: template.id } });
    const res = await api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', tablet).send({});
    expect(res.status).toBe(200);
    return { id: doc.id, version: res.body.document.version as number, nonce: res.body.signNonce as string };
  };
  const vectorFor = (d: { id: string; nonce: string }, evidence: EvidenceSummary) => {
    const binding: BiometricBinding = { documentId: d.id, documentSha256: PDF_SHA, nonce: d.nonce, signatureSha256: [sha256Hex(PNG)], evidence: [evidence] };
    return encryptLikeTablet({ binding }, binding);
  };
  const sign = (d: { id: string; version: number }, body: Record<string, unknown>) =>
    api().post(`/api/documents/${d.id}/sign`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`)
      .set('X-Device-Token', tablet).send({ elements: ELEMENTS, version: d.version, ...body });
  const row = (id: string) => prisma.document.findUniqueOrThrow({ where: { id } });
  const events = (id: string) => prisma.auditLog.findMany({ where: { documentId: id }, orderBy: { chainSeq: 'asc' } });

  it('firma N2 en una plantilla que exige N2: se acepta y queda el nivel en la BD y la auditoría', async () => {
    const d = await claimedWithPolicy({ minEvidenceLevel: 'N2' });
    const res = await sign(d, { encryptedVector: await vectorFor(d, PEN_EVIDENCE) });
    expect(res.status).toBe(200);
    const evidence = JSON.parse((await row(d.id)).evidenceJson!);
    expect(evidence).toMatchObject({ fields: [{ field: 1, level: 'N2', required: 'N2' }], override: null });
    const signed = (await events(d.id)).find(e => e.eventType === 'DOCUMENT_SIGNED')!;
    expect(signed.description).toContain('Nivel de evidencia: firma 1 N2 (mínimo N2).');
  });

  it('firma con el dedo (N1) donde se exige N2 sin justificación posible → 422 y sigue bloqueado', async () => {
    const d = await claimedWithPolicy({ minEvidenceLevel: 'N2' });
    const res = await sign(d, { encryptedVector: await vectorFor(d, FINGER_EVIDENCE), evidenceJustification: 'no hay lápiz en la planta' });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('EVIDENCE_LEVEL_INSUFFICIENT');
    expect((await row(d.id)).status).toBe('PROCESSING');
  });

  it('si la plantilla admite justificación: sin ella → 422; con ella → firmado y evento EVIDENCE_LEVEL_OVERRIDE', async () => {
    const d = await claimedWithPolicy({ minEvidenceLevel: 'N2', allowEvidenceOverride: true });
    const vector = await vectorFor(d, FINGER_EVIDENCE);
    const without = await sign(d, { encryptedVector: vector });
    expect(without.status).toBe(422);
    expect(without.body.code).toBe('EVIDENCE_JUSTIFICATION_REQUIRED');

    const ok = await sign(d, { encryptedVector: vector, evidenceJustification: 'El paciente no puede sujetar el lápiz' });
    expect(ok.status).toBe(200);
    const override = (await events(d.id)).find(e => e.eventType === 'EVIDENCE_LEVEL_OVERRIDE')!;
    expect(override.operatorId).toBe('ENF-A3');
    expect(override.description).toContain('El paciente no puede sujetar el lápiz');
    expect(JSON.parse((await row(d.id)).evidenceJson!).override).toEqual({ fields: [1], reason: 'El paciente no puede sujetar el lápiz' });
  });

  it('una plantilla con nivel mínimo no se puede firmar sin vector biométrico', async () => {
    const d = await claimedWithPolicy({ minEvidenceLevel: 'N1' });
    const res = await sign(d, {});
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('EVIDENCE_LEVEL_INSUFFICIENT');
  });

  it('el nivel no se puede declarar: un resumen falso que dice N3 no existe como fuente', async () => {
    const d = await claimedWithPolicy({ minEvidenceLevel: 'N3', allowEvidenceOverride: false });
    const res = await sign(d, { encryptedVector: await vectorFor(d, PEN_EVIDENCE) });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('EVIDENCE_LEVEL_INSUFFICIENT');
  });

  it('la API de plantillas rechaza un nivel mínimo inválido', async () => {
    const it_ = await makeUser(t.tenant.id, 'IT', { operatorId: 'IT-A3', pin: '9753' });
    const itToken = await sessionFor(t.tenant, t.password, it_.user.operatorId, it_.pin);
    const res = await api().post('/api/templates').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${itToken}`)
      .send({ name: 'Mala', schemaJson: JSON.stringify([{ id: 'f', type: 'firma', minEvidenceLevel: 'N7' }]) });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/N1, N2 o N3/);
  });
});
