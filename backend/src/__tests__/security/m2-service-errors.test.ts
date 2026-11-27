import '../test-db';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { removeTestDb } from '../test-db';
import { makeTenant, MINIMAL_PDF, prisma, logged } from '../helpers';
import { AppError, mapError } from '../../errors';
import { PrintService } from '../../services/print.service';
import { TsaService } from '../../services/tsa.service';
import { logger } from '../../lib/logger';

// `lp` falla con mensajes que contienen rutas internas
jest.mock('child_process', () => ({
  ...jest.requireActual('child_process'),
  execFile: (...args: unknown[]) => (args[args.length - 1] as (err: Error) => void)(Object.assign(new Error('lp: unable to open /var/spool/cups/d00123-001: Permission denied'), { stderr: 'cups-secret' })),
}));

const LEAKS = /\/var\/spool|cups|10\.0\.0\.5|ECONNREFUSED|Traceback|node_modules|\/srv\//;

afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

/** M2: los errores de impresión y del motor de firma no deben filtrar rutas, hosts ni trazas. */
describe('M2 · errores de servicios externos', () => {
  const pdf = path.join(os.tmpdir(), `m2-${process.pid}.pdf`);
  beforeAll(() => fs.writeFileSync(pdf, MINIMAL_PDF));
  afterAll(() => fs.rmSync(pdf, { force: true }));
  let errSpy: jest.SpyInstance;
  beforeEach(() => { errSpy = jest.spyOn(logger, 'error').mockImplementation(() => {}); });
  afterEach(() => errSpy.mockRestore());

  it('impresión: el fallo de `lp` es un 502 con texto propio; la causa real solo va al log', async () => {
    const t = await makeTenant();
    await prisma.setting.create({ data: { tenantId: t.tenant.id, key: 'printer_name', value: 'HP-Planta1' } });
    const error = await PrintService.printDocument(t.tenant.id, pdf).catch(e => e);
    expect(error).toBeInstanceOf(AppError);
    expect(error.statusCode).toBe(502);
    expect(mapError(error).body.error).not.toMatch(LEAKS);
    expect(logged(errSpy)).toContain('/var/spool/cups');
  });

  it('impresión: sin impresora configurada es 422 con mensaje claro', async () => {
    const t = await makeTenant();
    await expect(PrintService.printDocument(t.tenant.id, pdf)).rejects.toMatchObject({ statusCode: 422 });
  });

  describe('motor de firma', () => {
    let fetchSpy: jest.SpyInstance;
    beforeEach(() => { fetchSpy = jest.spyOn(global, 'fetch'); });
    afterEach(() => fetchSpy.mockRestore());
    const sign = () => TsaService.flattenAndSignPdf(pdf, 'f.pdf', 'doc', [], 'sin-certificado');

    it('error 500 del motor con traza → 502 genérico (la traza solo va al log)', async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({ detail: 'Traceback (most recent call last): File "/srv/app/main.py"' }), { status: 500 }));
      const error = await sign().catch(e => e);
      expect(error).toBeInstanceOf(AppError);
      expect(error.statusCode).toBe(502);
      expect(mapError(error).body.error).not.toMatch(LEAKS);
      expect(logged(errSpy)).toContain('Traceback');
    });

    it('motor inalcanzable → 502 genérico', async () => {
      fetchSpy.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:8000'));
      const error = await sign().catch(e => e);
      expect(error.statusCode).toBe(502);
      expect(mapError(error).body.error).not.toMatch(LEAKS);
    });

    it('tiempo de espera agotado → 504 con texto propio', async () => {
      fetchSpy.mockRejectedValue(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
      const error = await sign().catch(e => e);
      expect(error.statusCode).toBe(504);
      expect(error.message).toMatch(/no respondió a tiempo/);
    });

    it('422 y 503 del motor siguen llegando con su mensaje (son útiles para el usuario)', async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({ detail: 'No hay certificado de sellado configurado.' }), { status: 503 }));
      await expect(sign()).rejects.toMatchObject({ statusCode: 503, message: expect.stringContaining('certificado') });
    });
  });
});
