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
import { finalizeConsentDecision, parseConsentDecision } from '../../services/consent-decision';
import type { ResolvedSlot } from '../../services/signer-slots';

jest.mock('../../services/tsa.service', () => ({
  TsaService: { flattenAndSignPdf: jest.fn() },
}));
const flatten = TsaService.flattenAndSignPdf as jest.Mock;

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PATIENT = { role: 'PATIENT', name: 'Paciente Ficticio', idType: 'DNI', idNumber: '12345678Z', method: 'DOCUMENTO', relation: null };
const SCHEMA = [
  { id: 'pac', type: 'firma', x: 10, y: 10, width: 100, height: 40, page: 1, signerRole: 'PATIENT' },
  { id: 'tes', type: 'firma', x: 10, y: 60, width: 100, height: 40, page: 1, signerRole: 'WITNESS' },
  { id: 'acepto', type: 'checkbox', x: 10, y: 120, width: 20, height: 20, page: 1, label: 'Acepto', required: true, filledBy: 'PATIENT' },
];
const REASON_WITH_HEALTH_DATA = 'No acepta transfusiones por sus creencias';

const slot = (role: ResolvedSlot['role'], status: ResolvedSlot['status']): ResolvedSlot => ({
  order: 1, role, fieldIds: ['x'], required: true, status, fieldNumbers: [], identity: null, operatorId: null, evidenceLevel: null,
});

describe('B4 · decisión de denegar', () => {
  it('sin decisión: consentimiento otorgado', () => {
    expect(parseConsentDecision(undefined)).toBeNull();
    expect(parseConsentDecision(null)).toBeNull();
  });

  it('limpia el motivo', () => {
    expect(parseConsentDecision({ decision: 'REJECTED', role: 'PATIENT', reason: '  No   quiere\u0007 ' })).toEqual({ decision: 'REJECTED', role: 'PATIENT', reason: 'No quiere' });
  });

  it.each([
    ['otra decisión', { decision: 'ACCEPTED', role: 'PATIENT' }],
    ['un testigo no deniega', { decision: 'REJECTED', role: 'WITNESS' }],
    ['el profesional no deniega', { decision: 'REJECTED', role: 'PROFESSIONAL' }],
    ['motivo no textual', { decision: 'REJECTED', role: 'PATIENT', reason: 42 }],
    ['motivo enorme', { decision: 'REJECTED', role: 'PATIENT', reason: 'x'.repeat(501) }],
    ['no es un objeto', 'REJECTED'],
  ])('rechaza: %s', (_l, raw) => {
    expect(() => parseConsentDecision(raw)).toThrow(expect.objectContaining({ code: 'CONSENT_DECISION_INVALID' }));
  });

  it('sin firma de quien deniega exige un motivo suficiente', () => {
    const input = { decision: 'REJECTED' as const, role: 'PATIENT' as const, reason: 'No' };
    expect(() => finalizeConsentDecision(input, [slot('PATIENT', 'NOT_SIGNED')])).toThrow(expect.objectContaining({ code: 'REJECTION_REASON_REQUIRED' }));
    expect(finalizeConsentDecision(input, [slot('PATIENT', 'SIGNED')])).toMatchObject({ signedByRejecter: true, roleLabel: 'Paciente' });
    expect(() => finalizeConsentDecision({ ...input, role: 'REPRESENTATIVE' }, [slot('PATIENT', 'SIGNED')]))
      .toThrow(expect.objectContaining({ code: 'CONSENT_DECISION_INVALID' }));
  });
});

describe('B4 · firma de la negativa', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let nurse: string;
  let tablet: string;
  let keysDir: string;

  beforeAll(async () => {
    keysDir = fs.mkdtempSync(path.join(os.tmpdir(), 'b4-keys-'));
    process.env.BIOMETRIC_KEYS_DIR = keysDir;
    BiometricKeyService.init();
    t = await makeTenant();
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-B4', pin: '8642' });
    nurse = await sessionFor(t.tenant, t.password, 'ENF-B4', '8642');
    tablet = deviceTokenOf(nurse);
  });
  beforeEach(() => {
    flatten.mockReset();
    flatten.mockResolvedValue({ pdf: Buffer.from(`%PDF-1.4 B4 ${Math.random()}`), timestamp: 'STAMPED', seal: null });
  });
  afterAll(async () => {
    fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
    fs.rmSync(keysDir, { recursive: true, force: true });
    await prisma.$disconnect(); removeTestDb();
  });

  const claimed = async () => {
    const template = await prisma.template.create({ data: { tenantId: t.tenant.id, name: 'Transfusión', schemaJson: JSON.stringify(SCHEMA) } });
    const rel = `${t.tenant.id}/pending/b4-${crypto.randomBytes(4).toString('hex')}.pdf`;
    fs.mkdirSync(path.join(process.cwd(), 'uploads', path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(process.cwd(), 'uploads', rel), MINIMAL_PDF);
    const doc = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC-B4', filename: 'b4.pdf', pdfFilePath: rel, templateId: template.id } });
    const claim = await api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', tablet).send({});
    expect(claim.status).toBe(200);
    return { id: doc.id, version: claim.body.document.version as number, nonce: claim.body.signNonce as string };
  };

  const post = (d: { id: string }, body: Record<string, unknown>) =>
    api().post(`/api/documents/${d.id}/sign`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', tablet).send(body);

  const patientSigned = async (d: { id: string; version: number; nonce: string }) => {
    const binding: BiometricBinding = {
      documentId: d.id, documentSha256: sha256Hex(MINIMAL_PDF), nonce: d.nonce, signatureSha256: [sha256Hex(PNG)], evidence: [PEN_EVIDENCE],
    };
    return {
      elements: [
        { tipo: 'firma', valor: PNG, x: 0, y: 0, width: 1, height: 1, pagina: 1, campoId: 'pac' },
        { tipo: 'checkbox', valor: 'false', x: 0, y: 0, width: 1, height: 1, pagina: 1, campoId: 'acepto' },
      ],
      version: d.version,
      encryptedVector: await encryptLikeTablet({ binding }, binding),
      signers: [PATIENT],
    };
  };

  it('sin negativa, la casilla «Acepto» y el testigo siguen siendo obligatorios', async () => {
    const d = await claimed();
    const res = await post(d, await patientSigned(d));
    expect(res.status).toBe(422);
  });

  it('el paciente firma su negativa: se sella con la marca, sin exigir «Acepto» ni el testigo', async () => {
    const d = await claimed();
    const res = await post(d, { ...(await patientSigned(d)), consentDecision: { decision: 'REJECTED', role: 'PATIENT', reason: REASON_WITH_HEALTH_DATA } });
    expect(res.status).toBe(200);

    const evidence = flatten.mock.calls[0][6] as EvidenceRecord;
    expect(evidence.consent).toEqual({ decision: 'REJECTED', role: 'PATIENT', roleLabel: 'Paciente', reason: REASON_WITH_HEALTH_DATA, signedByRejecter: true });
    expect(evidence.signers.map(s => [s.role, s.status])).toEqual([['PATIENT', 'SIGNED'], ['WITNESS', 'NOT_SIGNED']]);

    const doc = await prisma.document.findUniqueOrThrow({ where: { id: d.id } });
    expect(doc).toMatchObject({ status: 'COMPLETED', consentDecision: 'REJECTED' });

    // La auditoría registra la negativa SIN el motivo (puede contener datos de salud o creencias)
    const logs = await prisma.auditLog.findMany({ where: { documentId: d.id, eventType: { in: ['DOCUMENT_SIGNED', 'CONSENT_REJECTED'] } } });
    expect(logs.map(l => l.eventType).sort()).toEqual(['CONSENT_REJECTED', 'DOCUMENT_SIGNED']);
    for (const l of logs) {
      expect(l.description).toContain('CONSENTIMIENTO DENEGADO por paciente (firmó la negativa');
      expect(l.description).not.toContain('transfusiones');
    }

    // La verificación pública lo dice
    const verify = await api().get(`/api/verify/${doc.verificationCode}`);
    expect(verify.body.consent).toBe('REJECTED');
  });

  it('negativa verbal: sin ninguna firma, con motivo e identificación; el paciente queda como no firmante', async () => {
    const d = await claimed();
    const res = await post(d, { elements: [], version: d.version, signers: [PATIENT], consentDecision: { decision: 'REJECTED', role: 'PATIENT', reason: 'Se niega a firmar y a continuar con la prueba' } });
    expect(res.status).toBe(200);
    const evidence = flatten.mock.calls[0][6] as EvidenceRecord;
    expect(evidence.consent?.signedByRejecter).toBe(false);
    expect(evidence.signers.find(s => s.role === 'PATIENT')).toMatchObject({ status: 'NOT_SIGNED', name: 'Paciente Ficticio', idNumberMasked: '*****678Z' });
  });

  it('negativa verbal sin motivo suficiente: 422 y no se sella', async () => {
    const d = await claimed();
    const res = await post(d, { elements: [], version: d.version, signers: [PATIENT], consentDecision: { decision: 'REJECTED', role: 'PATIENT', reason: 'No' } });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('REJECTION_REASON_REQUIRED');
    expect(flatten).not.toHaveBeenCalled();
  });

  it('sin decisión no se admite un envío vacío', async () => {
    const d = await claimed();
    expect((await post(d, { elements: [], version: d.version })).status).toBe(400);
  });
});
