import '../test-db';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { removeTestDb } from '../test-db';
import { api, deviceTokenOf, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { encryptLikeTablet, PEN_EVIDENCE, initTestServerKey } from '../biometric-helpers';
import { BiometricKeyService } from '../../services/biometric-key.service';
import { sha256Hex, type BiometricBinding } from '../../services/biometric-binding';
import { TsaService } from '../../services/tsa.service';
import type { EvidenceRecord } from '../../services/evidence-sheet';
import { AppError } from '../../errors';

const SIGNED_PDF = Buffer.from('%PDF-1.4 firmado con hoja de evidencias');

jest.mock('../../services/tsa.service', () => ({
  TsaService: { flattenAndSignPdf: jest.fn() },
}));
const flatten = TsaService.flattenAndSignPdf as jest.Mock;

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ELEMENTS = [{ tipo: 'firma', valor: PNG, x: 10, y: 10, width: 100, height: 40, pagina: 1 }];
const PATIENT_DNI = '12345678Z';

/** Regresión de A4: el registro de evidencias llega al motor completo, sin datos del paciente, y la auditoría guarda la huella del PDF firmado. */
describe('A4 · hoja de evidencias', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let nurse: string;
  let tablet: string;
  let keysDir: string;

  beforeAll(async () => {
    keysDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a4-keys-'));
    process.env.BIOMETRIC_KEYS_DIR = keysDir;
    initTestServerKey();
    t = await makeTenant();
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-A4', pin: '8642' });
    nurse = await sessionFor(t.tenant, t.password, 'ENF-A4', '8642');
    tablet = deviceTokenOf(nurse);
  });
  beforeEach(() => {
    flatten.mockReset();
    flatten.mockResolvedValue({ pdf: SIGNED_PDF, timestamp: 'STAMPED' });
  });
  afterAll(async () => {
    fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
    fs.rmSync(keysDir, { recursive: true, force: true });
    await prisma.$disconnect(); removeTestDb();
  });

  const claimed = async () => {
    const template = await prisma.template.create({
      data: { tenantId: t.tenant.id, name: 'Consentimiento quirúrgico', schemaJson: JSON.stringify([{ id: 'f1', type: 'firma', x: 10, y: 10, width: 100, height: 40, page: 1, minEvidenceLevel: 'N2' }]) },
    });
    const rel = `${t.tenant.id}/pending/a4-${crypto.randomBytes(4).toString('hex')}.pdf`;
    fs.mkdirSync(path.join(process.cwd(), 'uploads', path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(process.cwd(), 'uploads', rel), MINIMAL_PDF);
    const doc = await prisma.document.create({
      data: {
        tenantId: t.tenant.id, originPc: 'PC-PLANTA-3', filename: `consentimiento_${PATIENT_DNI}.pdf`, pdfFilePath: rel, templateId: template.id,
        extractedMetadata: JSON.stringify({ DNI: PATIENT_DNI, NOMBRE: 'PACIENTE' }),
      },
    });
    const res = await api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', tablet).send({});
    expect(res.status).toBe(200);
    return { id: doc.id, version: res.body.document.version as number, nonce: res.body.signNonce as string };
  };

  const signWithPen = async (d: { id: string; version: number; nonce: string }) => {
    const binding: BiometricBinding = {
      documentId: d.id, documentSha256: sha256Hex(MINIMAL_PDF), nonce: d.nonce, signatureSha256: [sha256Hex(PNG)], evidence: [PEN_EVIDENCE],
    };
    const vector = await encryptLikeTablet({ binding }, binding);
    const res = await api().post(`/api/documents/${d.id}/sign`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`)
      .set('X-Device-Token', tablet).send({ elements: ELEMENTS, version: d.version, encryptedVector: vector });
    return { res, vector };
  };

  it('el motor recibe el registro completo de evidencias', async () => {
    const d = await claimed();
    const { res, vector } = await signWithPen(d);
    expect(res.status).toBe(200);

    expect(flatten).toHaveBeenCalledTimes(1);
    const evidence = flatten.mock.calls[0][6] as EvidenceRecord;
    expect(evidence).toMatchObject({
      format: 'clinicsign-evidence',
      version: 1,
      document: { id: d.id, originalSha256: sha256Hex(MINIMAL_PDF), department: t.tenant.name, template: 'Consentimiento quirúrgico', originPc: 'PC-PLANTA-3' },
      professional: { operatorId: 'ENF-A4', name: 'U nurse', role: 'nurse' },
      tablet: (jwt.decode(tablet) as { tid: string }).tid,
      fields: [{ field: 1, page: 1, level: 'N2', required: 'N2', imageSha256: sha256Hex(PNG) }],
      override: null,
      biometric: { status: 'bound', envelopeSha256: sha256Hex(vector), keyId: BiometricKeyService.getServerKey()!.keyId },
    });
    expect(new Date(evidence.serverTime).getTime()).not.toBeNaN();
    expect(evidence.auditChain).toEqual({ seq: expect.any(Number), hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });

  it('no incluye datos del paciente (nombre de archivo ni metadatos extraídos)', async () => {
    const d = await claimed();
    await signWithPen(d);
    const serialized = JSON.stringify(flatten.mock.calls[0][6]);
    expect(serialized).not.toContain(PATIENT_DNI);
    expect(serialized).not.toContain('PACIENTE');
  });

  it('la auditoría y la BD guardan la huella del PDF firmado; el eslabón citado es anterior a la firma', async () => {
    const d = await claimed();
    await signWithPen(d);
    const signedSha = sha256Hex(SIGNED_PDF);

    const signed = await prisma.auditLog.findFirstOrThrow({ where: { documentId: d.id, eventType: 'DOCUMENT_SIGNED' } });
    expect(signed.description).toContain(`SHA-256 del PDF firmado: ${signedSha}.`);

    const stored = JSON.parse((await prisma.document.findUniqueOrThrow({ where: { id: d.id } })).evidenceJson!);
    expect(stored).toMatchObject({ format: 'clinicsign-evidence', signedPdfSha256: signedSha, timestampStatus: 'STAMPED' });
    expect(stored.auditChain.seq).toBeLessThan(signed.chainSeq!);

    // El eslabón citado existe en la cadena con ese hash
    const link = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: t.tenant.id, chainSeq: stored.auditChain.seq } });
    expect(link.hash).toBe(stored.auditChain.hash);
  });

  it('si el motor falla no queda registro de evidencias en la BD', async () => {
    const d = await claimed();
    flatten.mockRejectedValueOnce(new AppError('El motor de firma no responde.', 503));
    const { res } = await signWithPen(d);
    expect(res.status).toBe(503);
    const row = await prisma.document.findUniqueOrThrow({ where: { id: d.id } });
    expect(row.status).toBe('PROCESSING');
    expect(row.evidenceJson).toBeNull();
  });
});
