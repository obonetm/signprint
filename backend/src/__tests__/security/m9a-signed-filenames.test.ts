import '../test-db';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { removeTestDb } from '../test-db';
import { api, deviceTokenOf, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import appPrisma from '../../lib/prisma';
import { FilenameUtils, SIGNED_FILENAME_RE } from '../../utils/filename.utils';
import { renameSignedPdfs } from '../../bootstrap/rename-signed-pdfs';

// El motor Python no forma parte del test: la firma devuelve un PDF cualquiera
jest.mock('../../services/tsa.service', () => ({
  TsaService: { flattenAndSignPdf: jest.fn().mockResolvedValue({ pdf: Buffer.from('%PDF-1.4 firmado'), timestamp: 'STAMPED' }) },
}));

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ELEMENTS = [{ tipo: 'firma', valor: PNG, x: 10, y: 10, width: 100, height: 40, pagina: 1 }];
const PATIENT = { DNI: '12345678Z', NOMBRE: 'Lucía', APELLIDO1: 'Pérez', APELLIDO2: 'Gómez', NHC: 'NHC998877' };
const PII = Object.values(PATIENT);
const silent = { log: () => {}, warn: () => {} };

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

  describe('migración de PDF firmados antiguos', () => {
    let uploadsDir: string;
    const LEGACY = `${PATIENT.DNI}_${PATIENT.APELLIDO1}_${PATIENT.NHC}_1700000000000_firmado.pdf`;

    beforeEach(() => { uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinicsign-m9a-')); });
    afterEach(() => fs.rmSync(uploadsDir, { recursive: true, force: true }));

    const legacyDoc = async (opts: { writeFile?: boolean } = {}) => {
      const rel = path.join(t.tenant.id, 'completed', '2025', '11', LEGACY);
      if (opts.writeFile !== false) {
        fs.mkdirSync(path.join(uploadsDir, path.dirname(rel)), { recursive: true });
        fs.writeFileSync(path.join(uploadsDir, rel), 'contenido-firmado');
      }
      const doc = await prisma.document.create({
        data: {
          tenantId: t.tenant.id, originPc: 'PC', filename: 'x.pdf', status: 'COMPLETED', signedPdfPath: rel,
          auditLogs: { create: { tenantId: t.tenant.id, eventType: 'DOCUMENT_SIGNED', operatorId: 'ENF-M9', description: `Documento firmado. PDF firmado: ${rel}.` } },
        },
      });
      return { doc, rel };
    };
    const cleanup = (id: string) => prisma.$transaction([prisma.auditLog.deleteMany({ where: { documentId: id } }), prisma.document.delete({ where: { id } })]);

    it('renombra el archivo, actualiza la BD y la auditoría, y es idempotente', async () => {
      const { doc, rel } = await legacyDoc();

      const first = await renameSignedPdfs(appPrisma, { uploadsDir, log: silent });
      expect(first).toMatchObject({ renamed: 1, failed: 0 });

      const row = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
      expect(row.signedPdfPath).toBe(path.join(path.dirname(rel), `${doc.id}_firmado.pdf`));
      for (const value of PII) expect(row.signedPdfPath).not.toContain(value);
      expect(fs.readFileSync(path.join(uploadsDir, row.signedPdfPath!), 'utf8')).toBe('contenido-firmado');
      expect(fs.existsSync(path.join(uploadsDir, rel))).toBe(false);
      const [entry] = await prisma.auditLog.findMany({ where: { documentId: doc.id } });
      expect(entry.description).toContain(row.signedPdfPath!);
      expect(entry.description).not.toContain(PATIENT.DNI);

      const second = await renameSignedPdfs(appPrisma, { uploadsDir, log: silent });
      expect(second).toEqual({ renamed: 0, recovered: 0, missing: 0, failed: 0 });
      expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).signedPdfPath).toBe(row.signedPdfPath);
      await cleanup(doc.id);
    });

    it('si el proceso murió tras el rename, la siguiente ejecución completa la BD sin perder la referencia', async () => {
      const { doc, rel } = await legacyDoc();
      const target = path.join(uploadsDir, path.dirname(rel), `${doc.id}_firmado.pdf`);
      fs.renameSync(path.join(uploadsDir, rel), target);           // rename hecho, BD sin actualizar

      expect(await renameSignedPdfs(appPrisma, { uploadsDir, log: silent })).toMatchObject({ recovered: 1, failed: 0 });
      expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).signedPdfPath).toBe(path.relative(uploadsDir, target));
      await cleanup(doc.id);
    });

    it('si la BD falla, el archivo recupera su nombre y la referencia sigue siendo válida', async () => {
      const { doc, rel } = await legacyDoc();
      const failingDb = new Proxy(appPrisma, {
        get: (target, prop) => (prop === '$transaction' ? () => Promise.reject(new Error('BD caída')) : Reflect.get(target, prop)),
      });

      expect(await renameSignedPdfs(failingDb, { uploadsDir, log: silent })).toMatchObject({ renamed: 0, failed: 1 });
      expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).signedPdfPath).toBe(rel);
      expect(fs.existsSync(path.join(uploadsDir, rel))).toBe(true);
      await cleanup(doc.id);
    });

    it('sin archivo en disco no toca la BD; la simulación no cambia nada', async () => {
      const missing = await legacyDoc({ writeFile: false });
      expect(await renameSignedPdfs(appPrisma, { uploadsDir, log: silent })).toMatchObject({ missing: 1, renamed: 0 });
      expect((await prisma.document.findUniqueOrThrow({ where: { id: missing.doc.id } })).signedPdfPath).toBe(missing.rel);
      await cleanup(missing.doc.id);

      const { doc, rel } = await legacyDoc();
      expect(await renameSignedPdfs(appPrisma, { uploadsDir, dryRun: true, log: silent })).toMatchObject({ renamed: 1 });
      expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).signedPdfPath).toBe(rel);
      expect(fs.existsSync(path.join(uploadsDir, rel))).toBe(true);
      await cleanup(doc.id);
    });
  });
});
