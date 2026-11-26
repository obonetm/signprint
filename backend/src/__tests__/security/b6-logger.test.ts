import fs from 'fs';
import path from 'path';
import { createLogger, isSensitiveKey, redactText, resolveLogLevel } from '../../lib/logger';
import { requestContext } from '../../lib/request-context';

/** B6: un único logger (pino) que nunca escribe secretos ni datos del paciente. */
describe('B6 · logger con redacción', () => {
  const capture = () => {
    const lines: string[] = [];
    const log = createLogger({ level: 'debug', destination: { write: (s: string) => { lines.push(s); } } });
    const out = () => lines.join('');
    const parsed = () => lines.map(l => JSON.parse(l));
    return { log, out, parsed };
  };

  it('redacta PIN, contraseñas, tokens y cabeceras de autenticación por clave (a cualquier profundidad)', () => {
    const { log, out, parsed } = capture();
    log.info({
      body: { operatorId: 'OP1', pin: '482913', password: 'Secreta-123', newPin: '111111' },
      req: { headers: { authorization: 'Bearer eyJhbGciOi.payload.firma', 'x-device-token': 'dev-tok-abc', 'X-Local-Agent-Token': 'agent-xyz' } },
      nested: { deep: { deviceToken: 'tok-nested', encryptedVector: 'AAAABBBBCCCC' } },
    }, 'login');
    const text = out();
    for (const secret of ['482913', 'Secreta-123', '111111', 'eyJhbGciOi', 'dev-tok-abc', 'agent-xyz', 'tok-nested', 'AAAABBBBCCCC']) {
      expect(text).not.toContain(secret);
    }
    const [line] = parsed();
    expect(line.body.operatorId).toBe('OP1');
    expect(line.body.pin).toBe('[REDACTED]');
    expect(line.req.headers['x-device-token']).toBe('[REDACTED]');
  });

  it('redacta DNI, NIE, NHC y metadatos del paciente dentro de los textos y de los errores', () => {
    const { log, out } = capture();
    const metadata = JSON.stringify({ DNI: '12345678Z', APELLIDO1: 'MARTINEZ', NOMBRE: 'LUCIA', NHC: '20810510', raw: '12345678Z_MARTINEZ_LUCIA_NHC20810510' });
    log.warn(`Paciente 12345678Z / X1234567L con NHC 20810510: ${metadata}`);
    log.error({ err: new Error('Fallo con 87654321X_GARCIA_NHC999') }, 'error de extracción');
    log.info({ extractedMetadata: metadata, documentId: 'doc-1' }, 'subida');
    const text = out();
    for (const pii of ['12345678Z', 'X1234567L', '20810510', 'MARTINEZ', 'LUCIA', '87654321X', 'GARCIA', 'NHC999']) {
      expect(text).not.toContain(pii);
    }
    expect(text).toContain('doc-1');
    expect(text).toContain('error de extracción');
  });

  it('logger.error(err) sin mensaje tampoco filtra el texto del error', () => {
    const { log, out } = capture();
    log.error(new Error('DNI 11223344B no válido'));
    expect(out()).not.toContain('11223344B');
    expect(out()).toContain('[DNI]');
  });

  it('las rutas dentro de uploads/ no se escriben', () => {
    expect(redactText('Guardado en /app/backend/uploads/tenant-1/completed/2026/11/a_firmado.pdf (10 bytes)'))
      .toBe('Guardado en uploads/[REDACTED] (10 bytes)');
    expect(redactText('C:\\ClinicalSign\\uploads\\t1\\informe.pdf')).toBe('uploads/[REDACTED]');
  });

  it('no altera textos sin datos personales (códigos y estados)', () => {
    expect(redactText('TSA_POLICY=fallback MUST_CHANGE_SECRET documento PENDING')).toBe('TSA_POLICY=fallback MUST_CHANGE_SECRET documento PENDING');
    expect(isSensitiveKey('tenantId')).toBe(false);
    expect(isSensitiveKey('SUPERADMIN_JWT_SECRET')).toBe(true);
  });

  it('cada línea emitida durante una petición lleva su requestId', () => {
    const { log, parsed } = capture();
    requestContext.run({ requestId: 'abc12345' }, () => log.info('dentro'));
    log.info('fuera');
    const [inside, outside] = parsed();
    expect(inside.requestId).toBe('abc12345');
    expect(outside.requestId).toBeUndefined();
  });

  it('nivel por LOG_LEVEL; silencioso en tests si no se indica', () => {
    expect(resolveLogLevel({ NODE_ENV: 'test' })).toBe('silent');
    expect(resolveLogLevel({ NODE_ENV: 'production' })).toBe('info');
    expect(resolveLogLevel({ NODE_ENV: 'production', LOG_LEVEL: 'WARN' })).toBe('warn');
    expect(resolveLogLevel({ NODE_ENV: 'production', LOG_LEVEL: 'ruido' })).toBe('info');
  });

  it('el código del servidor no usa console.* (todo pasa por el logger)', () => {
    const root = path.join(__dirname, '..', '..');
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (entry.name !== '__tests__') walk(full); continue; }
        if (!entry.name.endsWith('.ts')) continue;
        fs.readFileSync(full, 'utf8').split('\n').forEach((line, i) => {
          if (/\bconsole\.(log|info|warn|error|debug|trace)\(/.test(line)) offenders.push(`${path.relative(root, full)}:${i + 1}`);
        });
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
