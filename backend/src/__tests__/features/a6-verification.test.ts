import '../test-db';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { removeTestDb } from '../test-db';
import { api, deviceTokenOf, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor, jsonOf, jsonRead } from '../helpers';
import { encryptLikeTablet, PEN_EVIDENCE, addTestCustodyKey } from '../biometric-helpers';
import { sha256Hex, type BiometricBinding } from '../../services/biometric-binding';
import { TsaService } from '../../services/tsa.service';
import type { EvidenceRecord } from '../../services/evidence-sheet';
import { purgeExpiredDocuments } from '../../services/cron.service';
import {
  generateVerificationCode, normalizeVerificationCode, parseSealInfo, VERIFICATION_CODE_RE, verificationUrl,
} from '../../services/verification.service';

const SIGNED_PDF = Buffer.from('%PDF-1.4 firmado con CSV');
const SEAL = { subject: 'Common Name: Hospital de Prueba - Sello', issuer: 'Common Name: CA de Prueba', serial: 'abc123', notBefore: '2026-01-01T00:00:00+00:00', notAfter: '2028-01-01T00:00:00+00:00', selfSigned: false, testCertificate: false };

jest.mock('../../services/tsa.service', () => ({
  ...jest.requireActual('../../services/tsa.service'),   // constantes reales (marcas de auditoría)
  TsaService: { flattenAndSignPdf: jest.fn() },
}));
const flatten = TsaService.flattenAndSignPdf as jest.Mock;

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ELEMENTS = [{ tipo: 'firma', valor: PNG, x: 10, y: 10, width: 100, height: 40, pagina: 1 }];
const PATIENT_DNI = '12345678Z';

describe('A6 · CSV: generación y normalización', () => {
  it('genera códigos de 16 caracteres base32 de Crockford en 4 grupos, distintos cada vez', () => {
    const codes = new Set(Array.from({ length: 200 }, generateVerificationCode));
    expect(codes.size).toBe(200);
    for (const c of codes) expect(c).toMatch(VERIFICATION_CODE_RE);
  });

  it('normaliza lo que teclea una persona y rechaza lo que no puede ser un CSV', () => {
    expect(normalizeVerificationCode('7k3m 9qx2 h4rt 0vwz')).toBe('7K3M-9QX2-H4RT-0VWZ');
    expect(normalizeVerificationCode('7K3M-9QX2-H4RT-OVWZ')).toBe('7K3M-9QX2-H4RT-0VWZ'); // O → 0
    expect(normalizeVerificationCode('7K3M-9QX2-H4RT-IVWL')).toBe('7K3M-9QX2-H4RT-1VW1'); // I/L → 1
    for (const bad of ['', '7K3M-9QX2-H4RT', '7K3M-9QX2-H4RT-0VWU', 'x'.repeat(100), 42, null]) {
      expect(normalizeVerificationCode(bad)).toBeNull();
    }
  });

  it('la URL del QR sale de VERIFY_BASE_URL o PUBLIC_BASE_URL, y sin URL válida no hay QR', () => {
    const code = '7K3M-9QX2-H4RT-0VWZ';
    expect(verificationUrl(code, { PUBLIC_BASE_URL: 'https://firma.hospital.local/' })).toBe(`https://firma.hospital.local/verificar?csv=${code}`);
    expect(verificationUrl(code, { PUBLIC_BASE_URL: 'https://interno.local', VERIFY_BASE_URL: 'https://verifica.hospital.es' }))
      .toBe(`https://verifica.hospital.es/verificar?csv=${code}`);
    expect(verificationUrl(code, {})).toBeNull();
    expect(verificationUrl(code, { PUBLIC_BASE_URL: 'https://x.local/"><script>' })).toBeNull();
  });

  it('lee la cabecera X-Seal-Info del motor y tolera valores rotos', () => {
    const header = Buffer.from(JSON.stringify(SEAL), 'utf8').toString('base64');
    expect(parseSealInfo(header)).toEqual(SEAL);
    expect(parseSealInfo(null)).toBeNull();
    expect(parseSealInfo('no-es-base64-json')).toBeNull();
    expect(parseSealInfo(Buffer.from('{"subject":1}').toString('base64'))).toBeNull();
    // SEC-9: solo un `true` explícito marca el certificado de pruebas (motores anteriores no envían el campo)
    const old = { ...SEAL } as Partial<typeof SEAL>;
    delete old.testCertificate;
    expect(parseSealInfo(Buffer.from(JSON.stringify(old)).toString('base64'))!.testCertificate).toBe(false);
    expect(parseSealInfo(Buffer.from(JSON.stringify({ ...SEAL, testCertificate: 'true' })).toString('base64'))!.testCertificate).toBe(false);
  });
});

describe('A6 · CSV en la firma y verificación pública', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let nurse: string;
  let tablet: string;
  let keysDir: string;
  const previousBase = process.env.PUBLIC_BASE_URL;

  beforeAll(async () => {
    process.env.PUBLIC_BASE_URL = 'https://firma.hospital.local';
    keysDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a6-keys-'));
    process.env.BIOMETRIC_KEYS_DIR = keysDir;
    t = await makeTenant();
    await addTestCustodyKey(t.tenant.id);
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-A6', pin: '8642' });
    nurse = await sessionFor(t.tenant, t.password, 'ENF-A6', '8642');
    tablet = deviceTokenOf(nurse);
  });
  beforeEach(() => {
    flatten.mockReset();
    flatten.mockResolvedValue({ pdf: SIGNED_PDF, timestamp: 'STAMPED', seal: SEAL });
  });
  afterAll(async () => {
    if (previousBase === undefined) delete process.env.PUBLIC_BASE_URL; else process.env.PUBLIC_BASE_URL = previousBase;
    fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
    fs.rmSync(keysDir, { recursive: true, force: true });
    await prisma.$disconnect(); removeTestDb();
  });

  const signNewDocument = async () => {
    const template = await prisma.template.create({
      data: { tenantId: t.tenant.id, name: 'Consentimiento anestesia', schemaJson: jsonOf([{ id: 'f1', type: 'firma', x: 10, y: 10, width: 100, height: 40, page: 1 }]) },
    });
    const rel = `${t.tenant.id}/pending/a6-${crypto.randomBytes(4).toString('hex')}.pdf`;
    fs.mkdirSync(path.join(process.cwd(), 'uploads', path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(process.cwd(), 'uploads', rel), MINIMAL_PDF);
    const doc = await prisma.document.create({
      data: {
        tenantId: t.tenant.id, originPc: 'PC-A6', filename: `consentimiento_${PATIENT_DNI}.pdf`, pdfFilePath: rel, templateId: template.id,
        extractedMetadata: jsonOf({ DNI: PATIENT_DNI }),
      },
    });
    const claim = await api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', tablet).send({});
    expect(claim.status).toBe(200);
    const binding: BiometricBinding = {
      documentId: doc.id, documentSha256: sha256Hex(MINIMAL_PDF), nonce: claim.body.signNonce, signatureSha256: [sha256Hex(PNG)], evidence: [PEN_EVIDENCE],
    };
    const vector = await encryptLikeTablet({ binding }, binding);
    const res = await api().post(`/api/documents/${doc.id}/sign`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`)
      .set('X-Device-Token', tablet).send({ elements: ELEMENTS, version: claim.body.document.version, encryptedVector: vector });
    expect(res.status).toBe(200);
    return prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
  };

  it('el motor recibe el CSV y la URL, la hoja de evidencias los recoge y la BD los guarda', async () => {
    const doc = await signNewDocument();
    const verification = flatten.mock.calls[0][7] as { code: string; url: string };
    expect(verification.code).toMatch(VERIFICATION_CODE_RE);
    expect(verification.url).toBe(`https://firma.hospital.local/verificar?csv=${verification.code}`);
    expect((flatten.mock.calls[0][6] as EvidenceRecord).verification).toEqual(verification);

    expect(doc.verificationCode).toBe(verification.code);
    expect(doc.signedPdfSha256).toBe(sha256Hex(SIGNED_PDF));
    expect(jsonRead(doc.sealJson)).toEqual({ certificate: SEAL, timestamp: 'STAMPED', validation: null });

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { documentId: doc.id, eventType: 'DOCUMENT_SIGNED' } });
    expect(audit.description).toContain(`CSV: ${verification.code}.`);
    expect(audit.description).not.toContain('CERTIFICADO DE PRUEBAS');
  });

  it('AUDITORIA SEC-9: un PDF sellado con el certificado de pruebas del motor queda marcado en el documento y en la auditoría', async () => {
    flatten.mockResolvedValue({ pdf: SIGNED_PDF, timestamp: 'STAMPED', seal: { ...SEAL, selfSigned: true, testCertificate: true } });
    const doc = await signNewDocument();
    expect(jsonRead(doc.sealJson)).toMatchObject({ certificate: { testCertificate: true } });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { documentId: doc.id, eventType: 'DOCUMENT_SIGNED' } });
    expect(audit.description).toContain('[CERTIFICADO DE PRUEBAS');
    expect((await api().get(`/api/verify/${doc.verificationCode}`)).body.seal.testCertificate).toBe(true);
  });

  it('GET /api/verify/:csv responde sin sesión ni departamento, con estado, firmantes, huella y sello', async () => {
    const doc = await signNewDocument();
    const res = await api().get(`/api/verify/${doc.verificationCode}`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      csv: doc.verificationCode,
      status: 'VALID',
      consent: 'GRANTED',
      revocation: null,
      revokes: null,
      department: t.tenant.name,
      template: 'Consentimiento anestesia',
      signedAt: doc.signedAt!.toISOString(),
      signedPdfSha256: sha256Hex(SIGNED_PDF),
      // E5: sin renovaciones ni nivel informado por el motor simulado
      previousPdfSha256s: [],
      padesLevel: null,
      archiveExpiresAt: null,
      // ADR-0017: sellado con sello de tiempo: no hay sello posterior
      lateTimestampAt: null,
      seal: { ...SEAL, timestamp: 'STAMPED' },
      signers: [{ order: 1, role: 'PATIENT', roleLabel: 'Paciente', status: 'SIGNED', required: true, evidenceLevel: 'N2' }],
    });
  });

  it('no revela datos personales: ni nombres, ni documento, ni identificadores internos', async () => {
    const doc = await signNewDocument();
    const res = await api().get(`/api/verify/${doc.verificationCode}`);
    const body = JSON.stringify(res.body);
    for (const secret of [PATIENT_DNI, 'U nurse', 'ENF-A6', doc.id, t.tenant.id, 'PC-A6']) expect(body).not.toContain(secret);
  });

  it('acepta el código tecleado en minúsculas y sin guiones', async () => {
    const doc = await signNewDocument();
    const typed = doc.verificationCode!.replace(/-/g, '').toLowerCase();
    const res = await api().get(`/api/verify/${typed}`);
    expect(res.status).toBe(200);
    expect(res.body.csv).toBe(doc.verificationCode);
  });

  it('un código con formato inválido es 400; uno inexistente, 404 genérico', async () => {
    expect((await api().get('/api/verify/abc')).status).toBe(400);
    const res = await api().get(`/api/verify/${generateVerificationCode()}`);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('CSV_NOT_FOUND');
  });

  it('un documento no firmado no se puede consultar aunque tenga código', async () => {
    const code = generateVerificationCode();
    await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'x.pdf', status: 'PENDING', verificationCode: code } });
    expect((await api().get(`/api/verify/${code}`)).status).toBe(404);
  });

  it('tras la purga RGPD se informa de ello y se conserva la huella para comprobar copias', async () => {
    const doc = await signNewDocument();
    const old = new Date(); old.setFullYear(old.getFullYear() - 6);
    await prisma.document.update({ where: { id: doc.id }, data: { signedAt: old, createdAt: old } });
    await purgeExpiredDocuments();
    const res = await api().get(`/api/verify/${doc.verificationCode}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'PURGED', signedPdfSha256: sha256Hex(SIGNED_PDF) });
  });
});
