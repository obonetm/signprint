import '../test-db';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { removeTestDb } from '../test-db';
import { api, deviceTokenOf, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { encryptLikeTablet, PEN_EVIDENCE } from '../biometric-helpers';
import { BiometricKeyService } from '../../services/biometric-key.service';
import { sha256Hex, type BiometricBinding } from '../../services/biometric-binding';
import { TsaService } from '../../services/tsa.service';
import type { EvidenceRecord } from '../../services/evidence-sheet';
import { generateVerificationCode } from '../../services/verification.service';
import { REVOCATION_LAYOUT, REVOCATION_TEMPLATE_NAME, revocationTemplateSchema } from '../../services/revocation.service';
import { validateTemplateFields } from '../../services/template-fields';

jest.mock('../../services/tsa.service', () => ({
  TsaService: { flattenAndSignPdf: jest.fn() },
}));
const flatten = TsaService.flattenAndSignPdf as jest.Mock;

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PATIENT = { role: 'PATIENT', name: 'Paciente Ficticio', idType: 'DNI', idNumber: '12345678Z', method: 'DOCUMENTO', relation: null };

describe('B5 · plantilla del documento de revocación', () => {
  it('es una plantilla válida con firma del paciente y del profesional', () => {
    expect(validateTemplateFields(revocationTemplateSchema())).toBeNull();
    const fields = JSON.parse(revocationTemplateSchema()) as Array<{ type: string; signerRole?: string; x: number; width: number }>;
    expect(fields.filter(f => f.type === 'firma').map(f => f.signerRole).sort()).toEqual(['PATIENT', 'PROFESSIONAL']);
    // Coordenadas en el lienzo de 800 unidades: todo cabe en la página
    expect(fields.every(f => f.x + f.width <= 800)).toBe(true);
  });
});

describe('B5 · revocación del consentimiento', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let nurse: string;
  let tablet: string;
  let keysDir: string;
  let fetchSpy: jest.SpyInstance;

  beforeAll(async () => {
    keysDir = fs.mkdtempSync(path.join(os.tmpdir(), 'b5-keys-'));
    process.env.BIOMETRIC_KEYS_DIR = keysDir;
    BiometricKeyService.init();
    t = await makeTenant();
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-B5', pin: '8642' });
    nurse = await sessionFor(t.tenant, t.password, 'ENF-B5', '8642');
    tablet = deviceTokenOf(nurse);
  });
  beforeEach(() => {
    flatten.mockReset();
    flatten.mockResolvedValue({ pdf: Buffer.from(`%PDF-1.4 B5 ${Math.random()}`), timestamp: 'STAMPED', seal: null });
    // El motor genera el PDF de la revocación
    fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async () => new Response(MINIMAL_PDF, { status: 200, headers: { 'Content-Type': 'application/pdf' } }));
  });
  afterEach(() => fetchSpy.mockRestore());
  afterAll(async () => {
    fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
    fs.rmSync(keysDir, { recursive: true, force: true });
    await prisma.$disconnect(); removeTestDb();
  });

  const signedOriginal = async (extra: Record<string, unknown> = {}) => {
    const template = await prisma.template.create({ data: { tenantId: t.tenant.id, name: 'Anestesia', schemaJson: '[]' } });
    return prisma.document.create({
      data: {
        tenantId: t.tenant.id, originPc: 'PC-B5', filename: 'anestesia.pdf', status: 'COMPLETED', templateId: template.id,
        signedAt: new Date('2026-11-20T10:00:00Z'), verificationCode: generateVerificationCode(), signedPdfSha256: 'c'.repeat(64),
        extractedMetadata: JSON.stringify({ DNI: '12345678Z' }), ...extra,
      },
    });
  };
  const request = (body: Record<string, unknown>) =>
    api().post('/api/documents/revocations').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).send(body);

  const signRevocation = async (revocationId: string, extra: Record<string, unknown> = {}) => {
    const claim = await api().post(`/api/documents/${revocationId}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', tablet).send({});
    expect(claim.status).toBe(200);
    const revDoc = await prisma.document.findUniqueOrThrow({ where: { id: revocationId } });
    const pdfBytes = fs.readFileSync(path.join(process.cwd(), 'uploads', revDoc.pdfFilePath!));
    const binding: BiometricBinding = {
      documentId: revocationId, documentSha256: sha256Hex(pdfBytes), nonce: claim.body.signNonce,
      signatureSha256: [sha256Hex(PNG), sha256Hex(PNG)], evidence: [PEN_EVIDENCE, PEN_EVIDENCE],
    };
    return api().post(`/api/documents/${revocationId}/sign`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', tablet).send({
      elements: [
        { tipo: 'firma', valor: PNG, x: 0, y: 0, width: 1, height: 1, pagina: 1, campoId: 'rev-firma-paciente' },
        { tipo: 'firma', valor: PNG, x: 0, y: 0, width: 1, height: 1, pagina: 1, campoId: 'rev-firma-profesional' },
        { tipo: 'texto', valor: 'Prefiere otro centro', x: 0, y: 0, width: 1, height: 1, pagina: 1, campoId: 'rev-motivo' },
      ],
      version: claim.body.document.version,
      encryptedVector: await encryptLikeTablet({ binding }, binding),
      signers: [PATIENT],
      ...extra,
    });
  };

  it('por el CSV de la copia del paciente: genera el documento de revocación pendiente, vinculado y con su plantilla', async () => {
    const original = await signedOriginal();
    const res = await request({ csv: original.verificationCode!.toLowerCase().replace(/-/g, ' ') });
    expect(res.status).toBe(201);
    const rev = res.body.document;
    expect(rev).toMatchObject({ status: 'PENDING', revokesDocumentId: original.id, filename: 'Revocacion - anestesia.pdf' });
    expect(rev.template.name).toBe(REVOCATION_TEMPLATE_NAME);
    expect(fs.existsSync(path.join(process.cwd(), 'uploads', rev.pdfFilePath))).toBe(true);

    // El motor recibe los datos del original y la posición de los campos
    const body = JSON.parse(String((fetchSpy.mock.calls[0][1] as RequestInit).body));
    expect(body).toMatchObject({ template: 'Anestesia', csv: original.verificationCode, sha256: 'c'.repeat(64) });
    expect(body.fields).toHaveLength(REVOCATION_LAYOUT.length);

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { documentId: original.id, eventType: 'CONSENT_REVOCATION_REQUESTED' } });
    expect(audit.description).toContain(rev.id);
    // T-00.6: la creación del documento de revocación también se audita, en él y sin datos del paciente
    const created = await prisma.auditLog.findMany({ where: { documentId: rev.id } });
    expect(created.map(l => l.eventType)).toEqual(['DOCUMENT_RECEIVED']);
    expect(created[0].description).toContain(original.id);
    expect(created[0].description).not.toMatch(/anestesia|Paciente Ficticio|12345678Z/i);

    // Una sola revocación pendiente por documento
    const again = await request({ documentId: original.id });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('REVOCATION_PENDING');
  });

  it('al firmarse, el original queda revocado sin tocar su PDF; la verificación de ambos lo dice', async () => {
    const original = await signedOriginal();
    const rev = (await request({ documentId: original.id })).body.document;
    const res = await signRevocation(rev.id);
    expect(res.status).toBe(200);

    const evidence = flatten.mock.calls[0][6] as EvidenceRecord;
    expect(evidence.revokes).toEqual({
      documentId: original.id, csv: original.verificationCode, template: 'Anestesia', signedAt: '2026-11-20T10:00:00.000Z', signedPdfSha256: 'c'.repeat(64),
    });

    const updated = await prisma.document.findUniqueOrThrow({ where: { id: original.id } });
    expect(updated.revokedByDocumentId).toBe(rev.id);
    expect(updated.revokedAt).not.toBeNull();
    expect(updated.signedPdfSha256).toBe('c'.repeat(64));

    const revoked = await prisma.auditLog.findFirstOrThrow({ where: { documentId: original.id, eventType: 'CONSENT_REVOKED' } });
    const revSigned = await prisma.document.findUniqueOrThrow({ where: { id: rev.id } });
    expect(revoked.description).toContain(revSigned.verificationCode!);

    const verifyOriginal = await api().get(`/api/verify/${original.verificationCode}`);
    expect(verifyOriginal.body.revocation).toEqual({ revokedAt: updated.revokedAt!.toISOString(), csv: revSigned.verificationCode });
    const verifyRevocation = await api().get(`/api/verify/${revSigned.verificationCode}`);
    expect(verifyRevocation.body.revokes).toEqual({ csv: original.verificationCode });

    // Ya revocado: no se puede volver a revocar
    const again = await request({ documentId: original.id });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('ALREADY_REVOKED');
  });

  it('una revocación no se puede «denegar»', async () => {
    const original = await signedOriginal();
    const rev = (await request({ documentId: original.id })).body.document;
    const res = await signRevocation(rev.id, { consentDecision: { decision: 'REJECTED', role: 'PATIENT', reason: 'No quiere revocar' } });
    expect(res.status).toBe(422);
    expect(flatten).not.toHaveBeenCalled();
  });

  it.each([
    ['un consentimiento denegado', { consentDecision: 'REJECTED' }, 'REVOCATION_NOT_ALLOWED'],
    ['un documento sin firmar', { status: 'PENDING' }, 'REVOCATION_NOT_ALLOWED'],
    ['un documento purgado', { filename: '[PURGED].pdf' }, 'REVOCATION_NOT_ALLOWED'],
  ])('no se revoca %s', async (_l, extra, code) => {
    const original = await signedOriginal(extra);
    const res = await request({ documentId: original.id });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(code);
  });

  it('código inexistente 404, sin código 400, otro departamento no se encuentra', async () => {
    expect((await request({ csv: generateVerificationCode() })).status).toBe(404);
    expect((await request({})).status).toBe(400);
    const other = await makeTenant();
    const foreign = await prisma.document.create({ data: { tenantId: other.tenant.id, originPc: 'X', filename: 'x.pdf', status: 'COMPLETED', verificationCode: generateVerificationCode() } });
    expect((await request({ documentId: foreign.id })).status).toBe(404);
  });
});
