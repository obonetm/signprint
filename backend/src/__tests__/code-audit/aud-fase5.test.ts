import '../test-db';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { removeTestDb } from '../test-db';
import { ENGINE_TIMEOUTS, EngineUnreachableError, engineFetch, engineUrl, looksLikePdf } from '../../lib/engine-client';
import { parseCertificateInfo, TsaService } from '../../services/tsa.service';
import { logger } from '../../lib/logger';

/** AUDITORIA fase 5: cliente único del motor (INT-1) y validación de sus respuestas (INT-3). */
describe('AUDITORÍA · fase 5 (cliente del motor)', () => {
  const env = { ...process.env };
  let fetchSpy: jest.SpyInstance;
  afterEach(() => { process.env = { ...env }; fetchSpy?.mockRestore(); });
  afterAll(() => removeTestDb());

  it('una sola URL (sin barra final) y la clave del motor en todas las llamadas', async () => {
    process.env.PYTHON_ENGINE_URL = 'http://motor.interno:8000/';
    process.env.ENGINE_API_KEY = 'k'.repeat(40);
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{}'));
    await engineFetch('/health', { method: 'GET', timeoutMs: ENGINE_TIMEOUTS.health });
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('http://motor.interno:8000/health');
    expect((init.headers as Record<string, string>)['X-Engine-Key']).toBe('k'.repeat(40));
    expect(init.signal).toBeInstanceOf(AbortSignal);

    delete process.env.PYTHON_ENGINE_URL;
    expect(engineUrl()).toBe('http://localhost:8000');   // antes health usaba otro valor por defecto
  });

  it('distingue "no respondió a tiempo" de "no se pudo conectar"', async () => {
    fetchSpy = jest.spyOn(global, 'fetch').mockRejectedValueOnce(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
    await expect(engineFetch('/x')).rejects.toMatchObject({ name: 'EngineUnreachableError', kind: 'timeout' });
    fetchSpy.mockRejectedValueOnce(new TypeError('fetch failed'));
    const err = await engineFetch('/x').catch(e => e);
    expect(err).toBeInstanceOf(EngineUnreachableError);
    expect(err.kind).toBe('network');
  });

  it('INT-3: reconoce un PDF y rechaza la validación de certificado con forma inesperada', () => {
    expect(looksLikePdf(Buffer.from('%PDF-1.7\n…'))).toBe(true);
    expect(looksLikePdf(Buffer.from('<html>502 Bad Gateway</html>'))).toBe(false);
    const ok = { subject: 's', issuer: 'i', not_before: '2026-01-01', not_after: '2027-01-01', days_remaining: 30, self_signed: false };
    expect(parseCertificateInfo(ok)).toEqual(ok);
    expect(parseCertificateInfo({ ...ok, days_remaining: '30' })).toBeNull();
    expect(parseCertificateInfo({ detail: 'ok' })).toBeNull();
  });

  it('INT-3: un 200 del motor que no es un PDF no se guarda como documento firmado (502)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f5-'));
    const pdfPath = path.join(dir, 'o.pdf');
    fs.writeFileSync(pdfPath, '%PDF-1.4 original');
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('<html>proxy</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }));
    const quiet = jest.spyOn(logger, 'error').mockImplementation(() => logger);
    try {
      await expect(TsaService.flattenAndSignPdf(pdfPath, 'o.pdf', 'doc-1', [], 'tenant-sin-certificado'))
        .rejects.toMatchObject({ statusCode: 502 });
    } finally {
      quiet.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('INT-3: validar un certificado con una respuesta 200 sin la forma esperada es 502, no un certificado "válido"', async () => {
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const quiet = jest.spyOn(logger, 'error').mockImplementation(() => logger);
    try {
      await expect(TsaService.validateCertificate(Buffer.from('p12'), 'x')).rejects.toMatchObject({ statusCode: 502 });
    } finally {
      quiet.mockRestore();
    }
  });
});
