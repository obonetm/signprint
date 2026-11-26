import '../test-db';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { removeTestDb } from '../test-db';
import { api, deviceTokenOf, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { encryptLikeTablet, PEN_EVIDENCE } from '../biometric-helpers';
import { BiometricKeyService } from '../../services/biometric-key.service';
import { sha256Hex, type BiometricBinding } from '../../services/biometric-binding';
import { TsaService } from '../../services/tsa.service';
import type { EvidenceRecord } from '../../services/evidence-sheet';
import { applyHandoffPolicy, parseHandoffs } from '../../services/handoff';
import { validateTemplateFields } from '../../services/template-fields';
import type { ResolvedSlot } from '../../services/signer-slots';

jest.mock('../../services/tsa.service', () => ({
  TsaService: { flattenAndSignPdf: jest.fn() },
}));
const flatten = TsaService.flattenAndSignPdf as jest.Mock;

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ELEMENTS = [{ tipo: 'firma', valor: PNG, x: 10, y: 10, width: 100, height: 40, pagina: 1, campoId: 'f1' }];
const IDENTITY = { role: 'PATIENT', name: 'Paciente Ficticio', idType: 'DNI', idNumber: '12345678Z', method: 'DOCUMENTO', relation: null };

const turn = (over: Record<string, unknown> = {}) => ({
  role: 'PATIENT', pagesRead: 2, totalPages: 2, readAloud: false, magnified: false,
  startedAt: '2026-11-27T09:00:00.000Z', endedAt: '2026-11-27T09:03:00.000Z', ...over,
});

const slot = (role: ResolvedSlot['role'], status: ResolvedSlot['status'] = 'SIGNED'): ResolvedSlot => ({
  order: 1, role, fieldIds: ['f1'], required: true, status, fieldNumbers: [1], identity: null, operatorId: null, evidenceLevel: null,
});

describe('B3 · informe de traspasos', () => {
  it('sin informe (tablet anterior): lista vacía', () => {
    expect(parseHandoffs(undefined)).toEqual([]);
    expect(parseHandoffs(null)).toEqual([]);
  });

  it('calcula en el servidor si leyó todas las páginas', () => {
    expect(parseHandoffs([turn()])[0]).toMatchObject({ role: 'PATIENT', readAllPages: true });
    expect(parseHandoffs([turn({ pagesRead: 1 })])[0].readAllPages).toBe(false);
  });

  it.each([
    ['no es una lista', { role: 'PATIENT' }],
    ['el profesional no se traspasa', [turn({ role: 'PROFESSIONAL' })]],
    ['rol desconocido', [turn({ role: 'ADMIN' })]],
    ['repetido', [turn(), turn()]],
    ['más páginas leídas que totales', [turn({ pagesRead: 3 })]],
    ['sin páginas', [turn({ totalPages: 0, pagesRead: 0 })]],
    ['booleanos', [turn({ readAloud: 'sí' })]],
    ['fecha rota', [turn({ startedAt: 'ayer' })]],
    ['termina antes de empezar', [turn({ endedAt: '2026-11-27T08:00:00.000Z' })]],
  ])('rechaza un informe no válido: %s', (_label, raw) => {
    expect(() => parseHandoffs(raw)).toThrow(expect.objectContaining({ statusCode: 422, code: 'HANDOFF_INVALID' }));
  });

  it('no admite el traspaso a alguien que no firmó', () => {
    expect(() => applyHandoffPolicy(parseHandoffs([turn({ role: 'WITNESS' })]), [slot('PATIENT'), slot('WITNESS', 'NOT_SIGNED')], false))
      .toThrow(expect.objectContaining({ code: 'HANDOFF_INVALID' }));
  });

  it('con lectura obligatoria, cada firmante (no el profesional) debe haber recorrido todas las páginas', () => {
    const slots = [slot('PATIENT'), slot('PROFESSIONAL')];
    expect(() => applyHandoffPolicy([], slots, true)).toThrow(expect.objectContaining({ code: 'FULL_READ_REQUIRED' }));
    expect(() => applyHandoffPolicy(parseHandoffs([turn({ pagesRead: 1 })]), slots, true)).toThrow(expect.objectContaining({ code: 'FULL_READ_REQUIRED' }));
    const map = applyHandoffPolicy(parseHandoffs([turn()]), slots, true);
    expect([...map.keys()]).toEqual(['PATIENT']);
  });

  it('sin lectura obligatoria, un firmante sin traspaso queda registrado como tal', () => {
    const map = applyHandoffPolicy([], [slot('PATIENT')], false);
    expect(map.get('PATIENT')).toBeNull();
  });
});

describe('B3 · plantillas: quién rellena cada campo', () => {
  const field = (extra: Record<string, unknown>) => JSON.stringify([{ id: 'c1', type: 'checkbox', x: 1, y: 1, width: 10, height: 10, page: 1, ...extra }]);
  it('admite filledBy en campos de valor', () => {
    expect(validateTemplateFields(field({ filledBy: 'PATIENT' }))).toBeNull();
  });
  it('rechaza filledBy desconocido o en campos que no se rellenan', () => {
    expect(validateTemplateFields(field({ filledBy: 'NADIE' }))).toMatch(/lo rellena/);
    expect(validateTemplateFields(JSON.stringify([{ id: 'f1', type: 'firma', x: 1, y: 1, width: 10, height: 10, page: 1, filledBy: 'PATIENT' }]))).toMatch(/lo rellena/);
  });
});

describe('B3 · firma con traspaso', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let nurse: string;
  let it_: string;
  let tablet: string;
  let keysDir: string;

  beforeAll(async () => {
    keysDir = fs.mkdtempSync(path.join(os.tmpdir(), 'b3-keys-'));
    process.env.BIOMETRIC_KEYS_DIR = keysDir;
    BiometricKeyService.init();
    t = await makeTenant();
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-B3', pin: '8642' });
    await makeUser(t.tenant.id, 'IT', { operatorId: 'IT-B3', pin: '9753' });
    nurse = await sessionFor(t.tenant, t.password, 'ENF-B3', '8642');
    it_ = await sessionFor(t.tenant, t.password, 'IT-B3', '9753');
    tablet = deviceTokenOf(nurse);
  });
  beforeEach(() => {
    flatten.mockReset();
    flatten.mockResolvedValue({ pdf: Buffer.from('%PDF-1.4 B3'), timestamp: 'STAMPED', seal: null });
  });
  afterAll(async () => {
    fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
    fs.rmSync(keysDir, { recursive: true, force: true });
    await prisma.$disconnect(); removeTestDb();
  });

  const claimed = async (requireFullRead: boolean) => {
    const template = await prisma.template.create({
      data: {
        tenantId: t.tenant.id, name: 'Consentimiento B3', requireFullRead,
        schemaJson: JSON.stringify([{ id: 'f1', type: 'firma', x: 10, y: 10, width: 100, height: 40, page: 1, signerRole: 'PATIENT' }]),
      },
    });
    const rel = `${t.tenant.id}/pending/b3-${crypto.randomBytes(4).toString('hex')}.pdf`;
    fs.mkdirSync(path.join(process.cwd(), 'uploads', path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(process.cwd(), 'uploads', rel), MINIMAL_PDF);
    const doc = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC-B3', filename: 'b3.pdf', pdfFilePath: rel, templateId: template.id } });
    const claim = await api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', tablet).send({});
    expect(claim.status).toBe(200);
    return { id: doc.id, version: claim.body.document.version as number, nonce: claim.body.signNonce as string };
  };

  const sign = async (d: { id: string; version: number; nonce: string }, handoff?: unknown) => {
    const binding: BiometricBinding = {
      documentId: d.id, documentSha256: sha256Hex(MINIMAL_PDF), nonce: d.nonce, signatureSha256: [sha256Hex(PNG)], evidence: [PEN_EVIDENCE],
    };
    const vector = await encryptLikeTablet({ binding }, binding);
    return api().post(`/api/documents/${d.id}/sign`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`)
      .set('X-Device-Token', tablet).send({ elements: ELEMENTS, version: d.version, encryptedVector: vector, signers: [IDENTITY], ...(handoff !== undefined ? { handoff } : {}) });
  };

  it('el traspaso llega a la hoja de evidencias y a la auditoría', async () => {
    const d = await claimed(false);
    const res = await sign(d, [turn({ readAloud: true })]);
    expect(res.status).toBe(200);
    const evidence = flatten.mock.calls[0][6] as EvidenceRecord;
    expect(evidence.fullReadRequired).toBe(false);
    expect(evidence.signers[0]).toMatchObject({
      role: 'PATIENT',
      handoff: { pagesRead: 2, totalPages: 2, readAllPages: true, readAloud: true, magnified: false, startedAt: '2026-11-27T09:00:00.000Z' },
    });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { documentId: d.id, eventType: 'DOCUMENT_SIGNED' } });
    expect(audit.description).toContain('Traspaso de la tablet: Paciente (tablet entregada; 2/2 páginas; lectura en voz alta).');
  });

  it('una tablet anterior a B3 (sin informe) sigue firmando y la hoja lo dice', async () => {
    const d = await claimed(false);
    expect((await sign(d)).status).toBe(200);
    expect((flatten.mock.calls[0][6] as EvidenceRecord).signers[0].handoff).toBeNull();
  });

  it('con lectura obligatoria: 422 si no leyó todo, 200 si lo hizo; sin consumir sellado al rechazar', async () => {
    const d = await claimed(true);
    const res = await sign(d, [turn({ pagesRead: 1 })]);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('FULL_READ_REQUIRED');
    expect(flatten).not.toHaveBeenCalled();
    const ok = await sign(d, [turn()]);
    expect(ok.status).toBe(200);
    expect((flatten.mock.calls[0][6] as EvidenceRecord).fullReadRequired).toBe(true);
  });

  it('IT activa la lectura obligatoria al crear o editar la plantilla', async () => {
    const schemaJson = JSON.stringify([{ id: 'f1', type: 'firma', x: 10, y: 10, width: 100, height: 40, page: 1 }]);
    const created = await api().post('/api/templates').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${it_}`)
      .send({ name: 'Con lectura', schemaJson, requireFullRead: true });
    expect(created.status).toBe(201);
    expect(created.body.requireFullRead).toBe(true);
    const updated = await api().put(`/api/templates/${created.body.id}`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${it_}`)
      .send({ name: 'Con lectura', schemaJson, version: created.body.version, requireFullRead: 'false' });
    expect(updated.status).toBe(200);
    expect(updated.body.requireFullRead).toBe(false);
    // Sin el campo, se conserva
    const kept = await api().put(`/api/templates/${created.body.id}`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${it_}`)
      .send({ name: 'Con lectura 2', schemaJson, version: updated.body.version });
    expect(kept.body.requireFullRead).toBe(false);
  });
});
