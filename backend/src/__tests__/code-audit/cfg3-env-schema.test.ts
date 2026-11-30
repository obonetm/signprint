import fs from 'fs';
import path from 'path';
import { validateEnv } from '../../config-schema';

/** AUDITORIA CFG-3: un valor de configuración no válido impide arrancar en vez de ignorarse en silencio. */
describe('CFG-3 · validación de las variables de entorno', () => {
  it('vacías o ausentes equivalen al valor por defecto', () => {
    expect(validateEnv({})).toEqual([]);
    expect(validateEnv({ RETENTION_YEARS: '', ADMIN_2FA_REQUIRED: ' ', TSA_POLICY: '' })).toEqual([]);
  });

  it('acepta valores válidos', () => {
    expect(validateEnv({
      PORT: '3000', PYTHON_ENGINE_URL: 'http://python-engine:8000', RETENTION_YEARS: '15', DISPLAY_TIMEZONE: 'Atlantic/Canary',
      DEVICE_TOKEN_TTL: '12h', ADMIN_2FA_REQUIRED: 'true', TSA_POLICY: 'strict', SIEM_SYSLOG_PROTOCOL: 'tcp', LOG_LEVEL: 'warn',
    })).toEqual([]);
  });

  it.each([
    ['ADMIN_2FA_REQUIRED', 'True'],          // antes: 2FA desactivado sin avisar
    ['RETENTION_YEARS', 'cinco'],            // antes: 5 años sin avisar
    ['RETENTION_YEARS', '0'],
    ['DISPLAY_TIMEZONE', 'Madrid'],          // antes: excepción al escribir la fecha en el PDF
    ['DEVICE_TOKEN_TTL', '30 días'],
    ['TSA_POLICY', 'lenient'],               // antes: strict sin avisar
    ['SIEM_SYSLOG_PROTOCOL', 'ssl'],          // ADR-0020: udp, tcp o tls
    ['PORT', '70000'],
    ['PYTHON_ENGINE_URL', 'python-engine:8000'],
    ['LOG_LEVEL', 'verbose'],
  ])('%s=%s no es válido y se informa con el nombre de la variable', (name, value) => {
    const errors = validateEnv({ [name]: value });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(`${name}=`);
  });

  it('los valores por defecto de docker-compose.yml son válidos', () => {
    const compose = fs.readFileSync(path.resolve(__dirname, '../../../../docker-compose.yml'), 'utf8');
    const env: Record<string, string> = {};
    for (const m of compose.matchAll(/^\s+- ([A-Z0-9_]+)=(.*)$/gm)) {
      const def = /^\$\{[A-Z0-9_]+:-(.*)\}$/.exec(m[2]);
      env[m[1]] = def ? def[1] : m[2];
    }
    expect(Object.keys(env).length).toBeGreaterThan(20);
    expect(validateEnv(env)).toEqual([]);
  });
});
