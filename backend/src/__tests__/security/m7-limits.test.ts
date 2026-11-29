import '../test-db';
import fs from 'fs';
import path from 'path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { DocumentIntelligenceService } from '../../services/document-intelligence.service';
import { TEMPLATE_MAX_BYTES } from '../../routes/template.routes';
import { logger } from '../../lib/logger';

async function textPdf(pages: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i++) doc.addPage().drawText(`Pagina ${i} DNI 12345678Z`, { x: 50, y: 700, font });
  return Buffer.from(await doc.save());
}

/** Regresión de M7: límites de subida y de cuerpo JSON, y análisis de PDF aislado y con tiempo máximo. */
describe('M7 · límites y aislamiento del análisis de PDF', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let itToken: string;
  let agentKey: string;
  const tenantDir = () => path.join(process.cwd(), 'uploads', t.tenant.id);

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'IT', { operatorId: 'M7-IT', pin: '1111' });
    itToken = await sessionFor(t.tenant, t.password, 'M7-IT', '1111');
    agentKey = (await api().post('/api/settings/agent-key').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${itToken}`)).body.agentKey;
  });
  afterAll(async () => {
    fs.rmSync(tenantDir(), { recursive: true, force: true });
    await prisma.$disconnect();
    removeTestDb();
  });

  describe('plantillas', () => {
    it('una plantilla de más de 20 MB → 413 en JSON y no queda el archivo parcial', async () => {
      const big = Buffer.concat([MINIMAL_PDF, Buffer.alloc(TEMPLATE_MAX_BYTES + 1 - MINIMAL_PDF.length)]);
      const res = await api().post('/api/templates').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${itToken}`)
        .field('name', 'Enorme').attach('pdf', big, { filename: 'grande.pdf', contentType: 'application/pdf' });
      expect(res.status).toBe(413);
      expect(res.headers['content-type']).toMatch(/application\/json/);
      expect(res.body.error).toMatch(/tamaño máximo/i);
      const dir = path.join(tenantDir(), 'templates');
      expect(fs.existsSync(dir) ? fs.readdirSync(dir) : []).toEqual([]);
      expect(await prisma.template.count({ where: { tenantId: t.tenant.id } })).toBe(0);
    });
  });

  describe('cuerpo JSON', () => {
    const json = (size: number) => JSON.stringify({ relleno: 'x'.repeat(size) });

    it('más de 1 MB fuera de /sign → 413 en JSON', async () => {
      const res = await api().post('/api/tenants/login').set('Content-Type', 'application/json').send(json(1.5 * 1024 * 1024));
      expect(res.status).toBe(413);
      expect(res.body).toEqual({ error: 'La petición es demasiado grande.' });
    });

    it('el límite pequeño también se aplica a rutas de documentos que no son la firma', async () => {
      const res = await api().post('/api/documents/abc/claim').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${itToken}`)
        .set('Content-Type', 'application/json').send(json(1.5 * 1024 * 1024));
      expect(res.status).toBe(413);
    });

    it('POST /api/documents/:id/sign admite hasta 10 MB (firma en base64)', async () => {
      const ok = await api().post('/api/documents/abc/sign').set('X-Tenant-Id', t.tenant.id)
        .set('Content-Type', 'application/json').send(json(3 * 1024 * 1024));
      expect(ok.status).not.toBe(413);                       // pasa el parser; falla después (sin sesión)
      const tooBig = await api().post('/api/documents/abc/sign').set('X-Tenant-Id', t.tenant.id)
        .set('Content-Type', 'application/json').send(json(11 * 1024 * 1024));
      expect(tooBig.status).toBe(413);
    });
  });

  describe('extracción de texto con pdf-parse', () => {
    const originalSource = DocumentIntelligenceService.workerSource;
    afterEach(() => {
      DocumentIntelligenceService.workerSource = originalSource;
      delete process.env.PDF_TEXT_TIMEOUT_MS;
      delete process.env.PDF_TEXT_MAX_PAGES;
      jest.restoreAllMocks();
    });

    it('extrae el texto en un worker y solo de las primeras páginas', async () => {
      process.env.PDF_TEXT_MAX_PAGES = '2';
      const text = await DocumentIntelligenceService.parsePdfText(await textPdf(4));
      expect(text).toContain('Pagina 1');
      expect(text).toContain('Pagina 2');
      expect(text).not.toContain('Pagina 3');
    });

    it('un análisis que no termina se corta por tiempo y no bloquea el proceso', async () => {
      DocumentIntelligenceService.workerSource = 'while (true) {}';
      process.env.PDF_TEXT_TIMEOUT_MS = '300';
      const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
      let ticks = 0;
      const ticker = setInterval(() => ticks++, 20);
      const started = Date.now();
      const text = await DocumentIntelligenceService.parsePdfText(MINIMAL_PDF);
      clearInterval(ticker);
      expect(text).toBe('');
      expect(Date.now() - started).toBeLessThan(5000);
      expect(ticks).toBeGreaterThan(3);                      // el event loop siguió libre mientras tanto
      expect(warn).toHaveBeenCalledWith({}, expect.stringMatching(/cancelada tras 300 ms/));
    });

    it('la subida de un documento se acepta sin metadatos si la extracción excede el tiempo', async () => {
      DocumentIntelligenceService.workerSource = 'while (true) {}';
      process.env.PDF_TEXT_TIMEOUT_MS = '300';
      const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
      const res = await api().post('/api/documents/upload').set('X-Tenant-Id', t.tenant.id).set('X-Local-Agent-Token', agentKey)
        .field('filename', 'lento.pdf').field('originPc', 'PC-M7')
        .attach('pdf', await textPdf(1), { filename: 'lento.pdf', contentType: 'application/pdf' });
      expect(res.status).toBe(201);
      const doc = await prisma.document.findUniqueOrThrow({ where: { id: res.body.document.id } });
      expect(doc.extractedMetadata).toBeNull();
      expect(warn).toHaveBeenCalledWith({}, expect.stringMatching(/sin metadatos/));
    });

    it('con la extracción normal la subida obtiene los metadatos', async () => {
      const res = await api().post('/api/documents/upload').set('X-Tenant-Id', t.tenant.id).set('X-Local-Agent-Token', agentKey)
        .field('filename', 'normal.pdf').field('originPc', 'PC-M7')
        .attach('pdf', await textPdf(1), { filename: 'normal.pdf', contentType: 'application/pdf' });
      expect(res.status).toBe(201);
      const doc = await prisma.document.findUniqueOrThrow({ where: { id: res.body.document.id } });
      expect(JSON.stringify(doc.extractedMetadata)).toContain('12345678Z');
    });
  });
});
