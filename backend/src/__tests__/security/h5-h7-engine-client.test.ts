import os from 'os';
import '../test-db';
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import type { SignatureElement } from '../../types/signature';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, MINIMAL_PDF, prisma, deviceTokenOf, sessionFor } from '../helpers';
import { TsaService } from '../../services/tsa.service';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ELEMENTS: SignatureElement[] = [{ tipo: 'firma', valor: PNG, x: 10, y: 10, width: 100, height: 40, pagina: 1 }];
const tmpPdf = path.join(os.tmpdir(), `engine-client-${process.pid}.pdf`);

const engineResponse = (status: number, body: unknown) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Regresión de H5 (clave del motor) y H7 (nunca un PDF sin sello) desde el lado del backend. */
describe('H5/H7 · cliente del motor PDF', () => {
  let fetchSpy: jest.SpyInstance;
  const savedKey = process.env.ENGINE_API_KEY;

  beforeAll(() => fs.writeFileSync(tmpPdf, MINIMAL_PDF));
  afterAll(async () => {
    fs.rmSync(tmpPdf, { force: true });
    if (savedKey === undefined) delete process.env.ENGINE_API_KEY; else process.env.ENGINE_API_KEY = savedKey;
    await prisma.$disconnect(); removeTestDb();
  });
  beforeEach(() => { fetchSpy = jest.spyOn(global, 'fetch'); });
  afterEach(() => fetchSpy.mockRestore());

  const callEngine = () => TsaService.flattenAndSignPdf(tmpPdf, 't.pdf', 'doc-1', ELEMENTS, 'tenant-x');

  describe('H5 · autenticación servidor-a-servidor', () => {
    it('envía la clave compartida en X-Engine-Key', async () => {
      process.env.ENGINE_API_KEY = 'k'.repeat(40);
      fetchSpy.mockResolvedValue(new Response(Buffer.from('%PDF firmado'), { status: 200 }));
      await callEngine();
      const init = fetchSpy.mock.calls[0][1] as RequestInit;
      expect((init.headers as Record<string, string>)['X-Engine-Key']).toBe('k'.repeat(40));
    });

    it('si el motor la rechaza (401) informa de la discrepancia de claves como 502, sin filtrar la clave', async () => {
      process.env.ENGINE_API_KEY = 'k'.repeat(40);
      fetchSpy.mockResolvedValue(engineResponse(401, { detail: 'Clave del motor no válida o ausente.' }));
      await expect(callEngine()).rejects.toMatchObject({ statusCode: 502 });
      await callEngine().catch(e => expect(e.message).not.toContain('k'.repeat(40)));
    });

    // Se lanza desde una carpeta vacía: dotenv lee el .env del directorio de trabajo, y el backend/.env de
    // desarrollo (que define ENGINE_API_KEY) hacía que el primer caso pasara a arrancar
    const backendDir = path.resolve(__dirname, '../../..');
    const emptyCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'h5-config-'));
    afterAll(() => fs.rmSync(emptyCwd, { recursive: true, force: true }));
    const runConfig = (env: Record<string, string>) =>
      spawnSync(process.execPath, [
        '-r', require.resolve('ts-node/register/transpile-only'),
        '-e', `require(${JSON.stringify(path.join(backendDir, 'src/config'))})`,
      ], {
        cwd: emptyCwd,
        env: {
          PATH: process.env.PATH!, TS_NODE_TRANSPILE_ONLY: '1', TS_NODE_PROJECT: path.join(backendDir, 'tsconfig.json'),
          JWT_SECRET: 'a'.repeat(40), SUPERADMIN_JWT_SECRET: 'b'.repeat(40), ...env,
        },
        encoding: 'utf8',
      });

    it('en producción el backend no arranca sin ENGINE_API_KEY', () => {
      const res = runConfig({ NODE_ENV: 'production' });
      expect(res.status).toBe(1);
      expect(res.stderr + res.stdout).toContain('ENGINE_API_KEY');
    });

    it('en producción arranca si está definida', () => {
      expect(runConfig({ NODE_ENV: 'production', ENGINE_API_KEY: 'k'.repeat(40) }).status).toBe(0);
    });
  });

  describe('H7 · sin certificado no se firma', () => {
    it('el 503 del motor (sin certificado) llega tal cual, con su mensaje, y no se trata como éxito', async () => {
      fetchSpy.mockResolvedValue(engineResponse(503, { detail: 'No hay certificado de sellado configurado. Suba el certificado del departamento.' }));
      await expect(callEngine()).rejects.toMatchObject({ statusCode: 503, message: expect.stringContaining('certificado') });
    });

    it('el 422 sigue propagándose con su mensaje', async () => {
      fetchSpy.mockResolvedValue(engineResponse(422, { detail: 'elementos fuera de rango' }));
      await expect(callEngine()).rejects.toMatchObject({ statusCode: 422 });
    });

    it('API: si el motor no puede sellar, /sign responde 503, el documento NO se completa y puede reintentarse', async () => {
      const t = await makeTenant();
      await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF', pin: '1111' });
      const token = await sessionFor(t.tenant, t.password, 'ENF', '1111');

      const rel = `${t.tenant.id}/pending/h7.pdf`;
      const full = path.join(process.cwd(), 'uploads', rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, MINIMAL_PDF);
      try {
        const doc = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'f.pdf', pdfFilePath: rel } });
        const claim = await api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`).set('X-Device-Token', deviceTokenOf(token)).send({ tabletId: 'T' });

        // Solo se intercepta la llamada al motor; las de supertest siguen su curso
        const real = global.fetch;
        fetchSpy.mockImplementation((url: string | URL | Request, init?: RequestInit) =>
          String(url).includes('/api/pdf/flatten')
            ? Promise.resolve(engineResponse(503, { detail: 'No hay certificado de sellado configurado.' }))
            : real(url, init));

        const res = await api().post(`/api/documents/${doc.id}/sign`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`).set('X-Device-Token', deviceTokenOf(token))
          .send({ elements: ELEMENTS, version: claim.body.document.version });

        expect(res.status).toBe(503);
        expect(res.body.error).toMatch(/certificado/i);
        const row = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
        expect(row.status).toBe('PROCESSING');          // no se marca como firmado
        expect(row.signedPdfPath).toBeNull();
        expect(row.version).toBe(claim.body.document.version);   // la versión no se consumió: se puede reintentar
      } finally {
        fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
      }
    });
  });
});
