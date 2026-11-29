import '../test-db';
import fs from 'fs';
import path from 'path';
import { removeTestDb } from '../test-db';
import { api, deviceTokenOf, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { FilenameUtils, SIGNED_FILENAME_RE } from '../../utils/filename.utils';

// El motor Python no forma parte del test: la firma devuelve un PDF cualquiera
jest.mock('../../services/tsa.service', () => ({
  TsaService: { flattenAndSignPdf: jest.fn().mockResolvedValue({ pdf: Buffer.from('%PDF-1.4 firmado'), timestamp: 'STAMPED' }) },
}));

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ELEMENTS = [{ tipo: 'firma', valor: PNG, x: 10, y: 10, width: 100, height: 40, pagina: 1 }];
const PATIENT = { DNI: '12345678Z', NOMBRE: 'Lucía', APELLIDO1: 'Pérez', APELLIDO2: 'Gómez', NHC: 'NHC998877' };
const PII = Object.values(PATIENT);

/** Regresión de M9-a: el PDF firmado no lleva datos personales en el nombre ni en la ruta. */
describe('M9-a · nombres de PDF firmados sin datos personales', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let nurse: string;

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-M9', pin: '1357' });
    nurse = await sessionFor(t.tenant, t.password, 'ENF-M9', '1357');
  });
  afterAll(async () => {
    fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
    await prisma.$disconnect(); removeTestDb();
  });

  it('generateSignedFilename devuelve solo <uuid>_firmado.pdf bajo tenantId/completed/AAAA/MM', async () => {
    const { signedRelPath } = await FilenameUtils.generateSignedFilename(t.tenant.id, new Date(2026, 2, 5));
    expect(path.dirname(signedRelPath)).toBe(path.join(t.tenant.id, 'completed', '2026', '03'));
    expect(path.basename(signedRelPath)).toMatch(SIGNED_FILENAME_RE);
  });

  it('al firmar, la ruta guardada no contiene DNI, nombre, apellidos ni NHC; la descarga lleva el nombre legible solo en la cabecera', async () => {
    const template = await prisma.template.create({
      data: { tenantId: t.tenant.id, name: 'Consentimiento', schemaJson: '[]', filenamePattern: '[DNI]_[APELLIDO1]_[APELLIDO2]_[NOMBRE]_[NHC]' },
    });
    const rel = `${t.tenant.id}/pending/m9-${Date.now()}.pdf`;
    const full = path.join(process.cwd(), 'uploads', rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, MINIMAL_PDF);
    const doc = await prisma.document.create({
      data: {
        tenantId: t.tenant.id, originPc: 'PC', templateId: template.id, pdfFilePath: rel,
        filename: `${PATIENT.DNI}_${PATIENT.APELLIDO1}_consentimiento.pdf`,
        extractedMetadata: JSON.stringify({ ...PATIENT, raw: `${PATIENT.DNI} ${PATIENT.NOMBRE}` }),
      },
    });

    const claim = await api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', deviceTokenOf(nurse)).send({ tabletId: 'TAB-M9' });
    expect(claim.status).toBe(200);
    const sign = await api().post(`/api/documents/${doc.id}/sign`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', deviceTokenOf(nurse))
      .send({ elements: ELEMENTS, version: claim.body.document.version });
    expect(sign.status).toBe(200);

    const row = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
    const signedPath = row.signedPdfPath!;
    expect(path.basename(signedPath)).toMatch(SIGNED_FILENAME_RE);
    for (const value of PII) expect(signedPath).not.toContain(value);
    expect(fs.existsSync(path.join(process.cwd(), 'uploads', signedPath))).toBe(true);

    // La ruta tampoco se copia al registro de auditoría
    const logs = await prisma.auditLog.findMany({ where: { documentId: doc.id } });
    for (const entry of logs) expect(entry.description).not.toContain(path.basename(signedPath));

    const download = await api().get(`/api/documents/${doc.id}/download`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`);
    expect(download.status).toBe(200);
    expect(decodeURIComponent(download.headers['content-disposition'])).toContain(`${PATIENT.DNI}_${PATIENT.APELLIDO1}_${PATIENT.APELLIDO2}_${PATIENT.NOMBRE}_${PATIENT.NHC}_firmado.pdf`);
  });

  it('downloadFilename no permite inyectar cabeceras ni rutas', () => {
    const name = FilenameUtils.downloadFilename({ filename: 'a.pdf', extractedMetadata: JSON.stringify({ DNI: '1\r\nSet-Cookie: x"/../' }), template: { filenamePattern: '[DNI]' } });
    expect(name).not.toMatch(/[\r\n"/\\]/);
    expect(FilenameUtils.contentDisposition(name)).not.toMatch(/[\r\n]/);
  });

});
