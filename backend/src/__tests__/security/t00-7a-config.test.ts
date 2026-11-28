import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import {
  ConfigError, DEFAULTS, EXAMPLE_VALUES, config, configFrom, envSchema, loadConfig, validateConfig, validateEnv, type EnvName,
} from '../../config-schema';
import { NOT_IN_ENV_EXAMPLE, renderEnvExample, variablesInLayout } from '../../config-env-example';

const ROOT = path.resolve(__dirname, '../../../..');
const SRC = path.resolve(__dirname, '../..');
const SECRETS = { JWT_SECRET: 'j'.repeat(40), SUPERADMIN_JWT_SECRET: 's'.repeat(40) };

/** T-00.7a: configuración centralizada y validada del backend (zod, fail-fast, `.env.example` generado). */
describe('T-00.7a · carga y validación (loadConfig)', () => {
  it('con los secretos obligatorios y nada más es válida y devuelve la configuración', () => {
    const loaded = loadConfig(SECRETS);
    expect(loaded.jwtSecret).toBe(SECRETS.JWT_SECRET);
    expect(loaded.superadminJwtSecret).toBe(SECRETS.SUPERADMIN_JWT_SECRET);
    expect(loaded.config.retentionYears).toBe(5);
  });

  it('falta una obligatoria: lanza ConfigError con un problema por variable, todos a la vez', () => {
    let error: unknown;
    try { loadConfig({}); } catch (e) { error = e; }
    expect(error).toBeInstanceOf(ConfigError);
    const issues = (error as ConfigError).issues;
    expect(issues).toHaveLength(2);
    expect(issues[0]).toContain('JWT_SECRET');
    expect(issues[0]).toContain('JWT_SECRET_FILE');
    expect(issues[1]).toContain('SUPERADMIN_JWT_SECRET');
  });

  it('un secreto vacío cuenta como ausente', () => {
    expect(() => loadConfig({ ...SECRETS, JWT_SECRET: '' })).toThrow(/JWT_SECRET/);
  });

  it('ENGINE_API_KEY solo es obligatoria en producción', () => {
    expect(() => loadConfig({ ...SECRETS })).not.toThrow();
    expect(() => loadConfig({ ...SECRETS, NODE_ENV: 'test' })).not.toThrow();
    expect(() => loadConfig({ ...SECRETS, NODE_ENV: 'production' })).toThrow(/ENGINE_API_KEY/);
    expect(() => loadConfig({ ...SECRETS, NODE_ENV: 'production', ENGINE_API_KEY: 'k'.repeat(40) })).not.toThrow();
  });

  it('un valor no válido lanza ConfigError con el nombre y el valor de la variable', () => {
    expect(() => loadConfig({ ...SECRETS, RETENTION_YEARS: 'cinco' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...SECRETS, RETENTION_YEARS: 'cinco' })).toThrow(/RETENTION_YEARS="cinco"/);
    expect(() => loadConfig({ ...SECRETS, ADMIN_2FA_REQUIRED: 'True' })).toThrow(/ADMIN_2FA_REQUIRED="True"/);
  });

  it('informa de todo junto: obligatorias ausentes y valores no válidos', () => {
    const issues = validateConfig({ NODE_ENV: 'production', PORT: '70000', TSA_POLICY: 'lenient' });
    expect(issues.some(i => i.startsWith('PORT='))).toBe(true);
    expect(issues.some(i => i.startsWith('TSA_POLICY='))).toBe(true);
    for (const name of ['JWT_SECRET', 'SUPERADMIN_JWT_SECRET', 'ENGINE_API_KEY']) expect(issues.some(i => i.includes(name))).toBe(true);
  });

  it('el mensaje de error no contiene el valor de ningún secreto', () => {
    let message = '';
    try { loadConfig({ ...SECRETS, NODE_ENV: 'production', ENGINE_API_KEY: 'k'.repeat(40), PORT: 'x' }); } catch (e) { message = (e as Error).message; }
    expect(message).toContain('PORT="x"');
    for (const secret of [SECRETS.JWT_SECRET, SECRETS.SUPERADMIN_JWT_SECRET, 'k'.repeat(40)]) expect(message).not.toContain(secret);
  });

  it('validateEnv sigue sin exigir secretos (solo las variables opcionales, como en CFG-3)', () => {
    expect(validateEnv({})).toEqual([]);
    expect(validateConfig({})).not.toEqual([]);
  });
});

describe('T-00.7a · lectura tipada (config)', () => {
  it('sin nada definido devuelve los valores por defecto de siempre', () => {
    const c = configFrom({});
    expect(c.port).toBe(3000);
    expect(c.pythonEngineUrl).toBe('http://localhost:8000');
    expect(c.retentionYears).toBe(5);
    expect(c.displayTimezone).toBe('Europe/Madrid');
    expect(c.lockTimeoutMinutes).toBe(30);
    expect(c.pdfTextTimeoutMs).toBe(15_000);
    expect(c.pdfTextMaxPages).toBe(10);
    expect(c.padesRenewBeforeDays).toBe(180);
    expect(c.deviceTokenTtl).toBe('30d');
    expect([c.loginRateLimitMax, c.superadminLoginRateLimitMax, c.telemetryRateLimitMax, c.verifyRateLimitMax, c.apiV1RateLimitPerMinute]).toEqual([30, 10, 60, 30, 120]);
    expect(c.licenseCheckIntervalMs).toBe(6 * 60 * 60 * 1000);
    expect(c.biometricKeyGraceHours).toBe(72);
    expect(c.biometricServerKeyGeneration).toBe(true);
    expect([c.siemSyslogPort, c.siemSyslogProtocol, c.siemAppName, c.siemIncludeDescription]).toEqual([514, 'udp', 'clinicsign', false]);
    expect([c.admin2faRequired, c.webhookAllowHttp, c.isProduction, c.isStandalone, c.isDocker]).toEqual([false, false, false, false, false]);
    expect(c.cupsServer).toBe('');
    expect(c.corsOrigins).toEqual([]);
    expect(c.webhookAllowedHosts).toEqual([]);
    expect(c.trustProxy).toBeUndefined();
    expect(c.engineApiKey).toBeUndefined();
  });

  it('los valores por defecto del esquema coinciden con los de DEFAULTS (una sola fuente)', () => {
    const c = configFrom({});
    expect(c.retentionYears).toBe(DEFAULTS.RETENTION_YEARS);
    expect(c.lockTimeoutMinutes).toBe(DEFAULTS.LOCK_TIMEOUT_MINUTES);
    expect(c.siemSyslogPort).toBe(DEFAULTS.SIEM_SYSLOG_PORT);
  });

  it('lee los valores definidos y recorta lo que antes se recortaba', () => {
    const c = configFrom({
      PORT: '8080', PYTHON_ENGINE_URL: 'http://motor:8000///', RETENTION_YEARS: '15', DISPLAY_TIMEZONE: 'Atlantic/Canary',
      LOCK_TIMEOUT_MINUTES: '5', ADMIN_2FA_REQUIRED: 'true', WEBHOOK_ALLOWED_HOSTS: ' *.Hospital.local , 10.0.0.5 ,',
      ALLOWED_ORIGINS: 'https://a.example, https://b.example', CUPS_SERVER: ' cups:631 ', SIEM_SYSLOG_HOST: ' siem.local ',
      SIEM_SYSLOG_PROTOCOL: 'tcp', NODE_ENV: 'production', IS_DOCKER: 'true',
    });
    expect(c.port).toBe(8080);
    expect(c.pythonEngineUrl).toBe('http://motor:8000');
    expect(c.retentionYears).toBe(15);
    expect(c.displayTimezone).toBe('Atlantic/Canary');
    expect(c.lockTimeoutMinutes).toBe(5);
    expect(c.admin2faRequired).toBe(true);
    expect(c.webhookAllowedHosts).toEqual(['*.hospital.local', '10.0.0.5']);
    expect(c.corsOrigins).toEqual(['https://a.example', 'https://b.example']);
    expect(c.cupsServer).toBe('cups:631');
    expect(c.siemSyslogHost).toBe('siem.local');
    expect(c.siemSyslogProtocol).toBe('tcp');
    expect(c.isProduction).toBe(true);
    expect(c.isDocker).toBe(true);
  });

  it.each([
    ['lockTimeoutMinutes', { LOCK_TIMEOUT_MINUTES: 'basura' }, 30],
    ['lockTimeoutMinutes', { LOCK_TIMEOUT_MINUTES: '0' }, 30],
    ['retentionYears', { RETENTION_YEARS: 'cinco' }, 5],
    ['retentionYears', { RETENTION_YEARS: '2.5' }, 5],
    ['pdfTextMaxPages', { PDF_TEXT_MAX_PAGES: '-1' }, 10],
    ['padesRenewBeforeDays', { PADES_RENEW_BEFORE_DAYS: 'x' }, 180],
    ['apiV1RateLimitPerMinute', { API_V1_RATE_LIMIT_PER_MINUTE: '0' }, 120],
    ['biometricKeyGraceHours', { BIOMETRIC_KEY_GRACE_HOURS: '-3' }, 72],
    ['siemSyslogPort', { SIEM_SYSLOG_PORT: 'x' }, 514],
  ] as const)('en ejecución, %s con un valor inservible cae al valor por defecto (%j)', (prop, env, expected) => {
    expect(configFrom(env)[prop]).toBe(expected);
  });

  it('BIOMETRIC_SERVER_KEY: solo "false" (sin importar mayúsculas ni espacios) impide generar la clave del servidor', () => {
    expect(configFrom({ BIOMETRIC_SERVER_KEY: ' FALSE ' }).biometricServerKeyGeneration).toBe(false);
    expect(configFrom({ BIOMETRIC_SERVER_KEY: 'true' }).biometricServerKeyGeneration).toBe(true);
    expect(configFrom({ BIOMETRIC_SERVER_KEY: 'quizá' }).biometricServerKeyGeneration).toBe(true);
  });

  it('`config` lee process.env en cada acceso (los tests y el arranque cambian variables en caliente)', () => {
    const saved = process.env.RETENTION_YEARS;
    try {
      process.env.RETENTION_YEARS = '7';
      expect(config.retentionYears).toBe(7);
      process.env.RETENTION_YEARS = '9';
      expect(config.retentionYears).toBe(9);
      delete process.env.RETENTION_YEARS;
      expect(config.retentionYears).toBe(5);
    } finally {
      if (saved === undefined) delete process.env.RETENTION_YEARS; else process.env.RETENTION_YEARS = saved;
    }
  });
});

describe('T-00.7a · el proceso no arranca con una configuración incorrecta', () => {
  const backendDir = path.resolve(__dirname, '../../..');
  // cwd vacío: dotenv no debe leer ningún .env (están prohibidos en el repositorio y el de desarrollo falsearía el caso)
  const emptyCwd = fs.mkdtempSync(path.join(os.tmpdir(), 't007a-cwd-'));
  afterAll(() => fs.rmSync(emptyCwd, { recursive: true, force: true }));

  const start = (env: Record<string, string>) => spawnSync(process.execPath, [
    '-r', require.resolve('ts-node/register/transpile-only'),
    '-e', `require(${JSON.stringify(path.join(backendDir, 'src/config'))}); console.log('ARRANCADO')`,
  ], {
    cwd: emptyCwd,
    env: { PATH: process.env.PATH!, TS_NODE_TRANSPILE_ONLY: '1', TS_NODE_PROJECT: path.join(backendDir, 'tsconfig.json'), ...env },
    encoding: 'utf8',
  });

  it('arranca con los secretos obligatorios', () => {
    const res = start(SECRETS);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('ARRANCADO');
  });

  it('sin secretos termina con código 1 y nombra todas las variables que faltan', () => {
    const res = start({});
    expect(res.status).toBe(1);
    expect(res.stdout).not.toContain('ARRANCADO');
    const output = res.stderr + res.stdout;
    expect(output).toContain('JWT_SECRET');
    expect(output).toContain('SUPERADMIN_JWT_SECRET');
  });

  it('con un valor no válido termina con código 1 y nombra la variable', () => {
    const res = start({ ...SECRETS, RETENTION_YEARS: 'cinco' });
    expect(res.status).toBe(1);
    expect(res.stderr + res.stdout).toContain('RETENTION_YEARS');
  });

  it('el valor de un secreto nunca llega al log', () => {
    const res = start({ ...SECRETS, TSA_POLICY: 'lenient' });
    expect(res.status).toBe(1);
    const output = res.stderr + res.stdout;
    expect(output).toContain('TSA_POLICY');
    expect(output).not.toContain(SECRETS.JWT_SECRET);
  });
});

describe('T-00.7a · .env.example generado desde el esquema', () => {
  const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

  it('el .env.example versionado coincide con lo generado (ejecute `npm run gen:env-example`)', () => {
    expect(read('.env.example')).toBe(renderEnvExample());
  });

  it('toda variable del esquema aparece en el ejemplo o está justificada en NOT_IN_ENV_EXAMPLE, nunca en ambos', () => {
    const inExample = new Set<EnvName>(variablesInLayout());
    for (const name of Object.keys(envSchema.shape) as EnvName[]) {
      const excluded = name in NOT_IN_ENV_EXAMPLE;
      expect({ name, documented: inExample.has(name) || excluded }).toEqual({ name, documented: true });
      expect({ name, both: inExample.has(name) && excluded }).toEqual({ name, both: false });
    }
    // y nada sobra: el ejemplo no puede nombrar variables que el esquema no conoce
    for (const name of inExample) expect(Object.keys(envSchema.shape)).toContain(name);
    for (const name of Object.keys(NOT_IN_ENV_EXAMPLE)) expect(Object.keys(envSchema.shape)).toContain(name);
  });

  it('los secretos obligatorios nunca van en el ejemplo', () => {
    const lines = read('.env.example').split('\n');
    for (const name of ['JWT_SECRET', 'SUPERADMIN_JWT_SECRET', 'CRYPTO_SECRET', 'ENGINE_API_KEY']) {
      expect(lines.some(l => l.startsWith(`${name}=`))).toBe(false);
    }
  });

  it('el ejemplo es una configuración válida', () => {
    const env: Record<string, string> = {};
    for (const m of read('.env.example').matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)) env[m[1]] = m[2];
    expect(Object.keys(env).length).toBeGreaterThan(30);
    expect(validateEnv(env)).toEqual([]);
  });

  it('los valores por defecto del ejemplo coinciden con los de docker-compose.yml para el backend', () => {
    const compose = read('docker-compose.yml');
    const backend = compose.slice(compose.indexOf('\n  backend:'), compose.indexOf('\n  python-engine:'));
    const composeDefaults: Record<string, string> = {};
    for (const m of backend.matchAll(/^\s+- ([A-Z0-9_]+)=\$\{[A-Z0-9_]+:-(.*)\}$/gm)) composeDefaults[m[1]] = m[2];
    expect(Object.keys(composeDefaults).length).toBeGreaterThan(20);

    const example: Record<string, string> = {};
    for (const m of read('.env.example').matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)) example[m[1]] = m[2];
    for (const [name, def] of Object.entries(composeDefaults)) {
      // Las variables con valor de ejemplo (p. ej. PUBLIC_BASE_URL) no tienen valor por defecto: el ejemplo es ilustrativo
      if (name in example && !(name in EXAMPLE_VALUES)) expect({ name, value: example[name] }).toEqual({ name, value: def });
    }
  });
});

describe('T-00.7a · nadie lee process.env fuera de la configuración', () => {
  /** Archivos de producción de src/ (sin tests). */
  const sources = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) return e.name === '__tests__' ? [] : sources(full);
      return e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [full] : [];
    });

  /**
   * Excepciones, cada una con su razón. Clave: archivo relativo a src/; valor: patrón que debe cumplir la línea.
   *  - config-schema.ts: es la lectura centralizada.
   *  - config.ts: pasa process.env al cargador (loadConfig) tras cargar .env y los secretos por archivo.
   *  - secrets.ts: `loadFileSecrets` COMPLETA process.env con los secretos de NOMBRE_FILE; es parte del arranque.
   *  - document-intelligence.service.ts: entorno mínimo del proceso hijo que analiza el PDF (PATH y SystemRoot del
   *    sistema, y las dos variables internas que el propio código fija para ese hijo); no son configuración.
   */
  const ALLOWED: Record<string, RegExp> = {
    'config-schema.ts': /process\.env/,
    'config.ts': /loadConfig\(process\.env\)/,
    'secrets.ts': /env: NodeJS\.ProcessEnv = process\.env/,
    'services/document-intelligence.service.ts': /process\.env\.(PATH|SystemRoot|CLINICSIGN_PDF_PARSE_PATH|CLINICSIGN_PDF_MAX_PAGES)\b/,
  };
  const isComment = (line: string) => /^\s*(\/\/|\*|\/\*)/.test(line);

  it('ningún archivo de src/ usa process.env salvo las excepciones documentadas', () => {
    const offenders: string[] = [];
    for (const file of sources(SRC)) {
      const rel = path.relative(SRC, file).split(path.sep).join('/');
      fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (!line.includes('process.env') || isComment(line)) return;
        const allowed = ALLOWED[rel];
        if (!allowed || !allowed.test(line)) offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
