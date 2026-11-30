import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync, spawnSync } from 'child_process';
import { loadFileSecrets } from '../../secrets';

const ROOT = path.resolve(__dirname, '../../../..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const SECRET_NAMES = ['JWT_SECRET', 'SUPERADMIN_JWT_SECRET', 'CRYPTO_SECRET', 'ENGINE_API_KEY', 'ENGINE_CERT_PASSWORD'];
/** PD-02: la contraseña de PostgreSQL tampoco puede ir en variables (ni suelta ni dentro de DATABASE_URL). */
const DB_SECRET_VARS = ['POSTGRES_PASSWORD', 'DB_PASSWORD', 'DATABASE_URL'];

const hasDocker = (() => {
  try { execFileSync('docker', ['compose', 'version'], { stdio: 'ignore' }); return true; } catch { return false; }
})();

/** Regresión de M11: contenedores endurecidos y secretos fuera de las variables de entorno. */
describe('M11 · secretos por archivo', () => {
  let dir: string;
  beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm11-secrets-')); });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const secretFile = (name: string, content: string) => { const f = path.join(dir, name); fs.writeFileSync(f, content); return f; };

  it('carga el valor del archivo y recorta el salto de línea final', () => {
    const env: NodeJS.ProcessEnv = { JWT_SECRET_FILE: secretFile('a', 'valor-secreto\n') };
    loadFileSecrets(env, ['JWT_SECRET']);
    expect(env.JWT_SECRET).toBe('valor-secreto');
  });

  it('una variable de entorno explícita tiene prioridad sobre el archivo (desarrollo)', () => {
    const env: NodeJS.ProcessEnv = { JWT_SECRET: 'desde-env', JWT_SECRET_FILE: secretFile('b', 'desde-archivo') };
    loadFileSecrets(env, ['JWT_SECRET']);
    expect(env.JWT_SECRET).toBe('desde-env');
  });

  it('sin NOMBRE_FILE no hace nada', () => {
    const env: NodeJS.ProcessEnv = {};
    loadFileSecrets(env, ['JWT_SECRET']);
    expect(env.JWT_SECRET).toBeUndefined();
  });

  it('un archivo inexistente o vacío es un error de despliegue, no se ignora', () => {
    expect(() => loadFileSecrets({ JWT_SECRET_FILE: path.join(dir, 'no-existe') }, ['JWT_SECRET'])).toThrow(/JWT_SECRET_FILE/);
    expect(() => loadFileSecrets({ JWT_SECRET_FILE: secretFile('vacio', '  \n') }, ['JWT_SECRET'])).toThrow(/vacío/);
  });

  describe('arranque del backend en producción', () => {
    // cwd vacío: así dotenv no carga backend/.env (que definiría los secretos como variables y tendrían prioridad)
    const run = (env: Record<string, string>) => {
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'm11-cwd-'));
      try {
        return spawnSync(process.execPath, ['-r', path.join(ROOT, 'backend/node_modules/ts-node/register/transpile-only'), '-e',
          `require(${JSON.stringify(path.join(ROOT, 'backend/src/config'))}); console.log(['JWT_SECRET','SUPERADMIN_JWT_SECRET','ENGINE_API_KEY'].map(k => !!process.env[k]).join(','))`], {
          cwd,
          env: { PATH: process.env.PATH!, TS_NODE_PROJECT: path.join(ROOT, 'backend/tsconfig.json'), TS_NODE_TRANSPILE_ONLY: '1', NODE_ENV: 'production', ...env },
          encoding: 'utf8',
        });
      } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    };

    it('arranca con SOLO secretos por archivo (ninguno en el entorno)', () => {
      const res = run({
        JWT_SECRET_FILE: secretFile('jwt', 'j'.repeat(40)),
        SUPERADMIN_JWT_SECRET_FILE: secretFile('sa', 's'.repeat(40)),
        ENGINE_API_KEY_FILE: secretFile('ek', 'e'.repeat(40)),
      });
      expect(res.status).toBe(0);
      expect(res.stdout.trim().split('\n').pop()).toBe('true,true,true');
    });

    it('no arranca si un archivo de secreto no existe', () => {
      const res = run({
        JWT_SECRET_FILE: path.join(dir, 'falta'),
        SUPERADMIN_JWT_SECRET_FILE: secretFile('sa2', 's'.repeat(40)),
        ENGINE_API_KEY_FILE: secretFile('ek2', 'e'.repeat(40)),
      });
      expect(res.status).toBe(1);
      expect(res.stderr + res.stdout).toContain('JWT_SECRET_FILE');
    });
  });
});

describe('M11 · imágenes', () => {
  const lastUser = (dockerfile: string) => [...read(dockerfile).matchAll(/^USER\s+(\S+)/gm)].map(m => m[1]).pop();

  it.each([
    ['backend/Dockerfile', 'node'],
    ['python-pdf-engine/Dockerfile', 'engine'],
    ['frontend-tablet/Dockerfile', '101'],
  ])('%s termina como usuario sin privilegios (%s)', (file, user) => {
    expect(lastUser(file)).toBe(user);
  });

  it('el frontend usa nginx sin privilegios en el puerto 8080 y el proxy apunta a ese puerto', () => {
    expect(read('frontend-tablet/Dockerfile')).toMatch(/FROM nginxinc\/nginx-unprivileged/);
    expect(read('frontend-tablet/nginx.conf')).toMatch(/listen 8080;/);   // el Dockerfile lo copia (ver M6)
    expect(read('nginx-proxy.conf')).toContain('proxy_pass http://frontend:8080/;');
    expect(read('nginx-proxy.conf')).not.toMatch(/http:\/\/frontend:80\b/);
  });

  it('el motor no incluye certificados en la imagen', () => {
    const ignore = read('python-pdf-engine/.dockerignore');
    expect(ignore).toContain('*.p12');
    expect(read('python-pdf-engine/Dockerfile')).not.toMatch(/generate_cert/);
  });
});

describe('AUDITORIA CFG-1 · variables de entorno del backend', () => {
  /** Variables que no deben ir en docker-compose.yml: internas, del sistema o solo de desarrollo. */
  const NOT_FOR_DOCKER = new Set([
    'PATH', 'SystemRoot',                         // entorno mínimo del proceso que analiza los PDF
    'CLINICSIGN_PDF_PARSE_PATH', 'CLINICSIGN_PDF_MAX_PAGES',    // se las pasa el backend a ese proceso
    'AGENT_DOWNLOADS_DIR',                        // el valor por defecto es el de la imagen
    'LICENSE_CHECK_INTERVAL_MS',                  // ajuste de pruebas
    'LICENSE_PUBLIC_KEY_PATH',                    // solo CI/desarrollo: se ignora con NODE_ENV=production
  ]);

  it('toda variable que lee el backend llega al contenedor (docker-compose.yml), salvo las internas', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== '__tests__') walk(p); } else if (p.endsWith('.ts')) files.push(p);
      }
    };
    walk(path.join(ROOT, 'backend/src'));
    const used = new Set(files.flatMap(f => [...fs.readFileSync(f, 'utf8').matchAll(/process\.env\.([A-Za-z0-9_]+)/g)].map(m => m[1])));
    const compose = read('docker-compose.yml');
    const missing = [...used].filter(v => !NOT_FOR_DOCKER.has(v) && !new RegExp(`\\b${v}(_FILE)?\\b`).test(compose));
    expect(missing).toEqual([]);
  });
});

(hasDocker ? describe : describe.skip)('M11 · docker-compose.yml', () => {
  // Forma mínima de la salida de `docker compose config --format json` que usan estas pruebas
  interface Service {
    read_only: boolean; privileged?: boolean; cap_drop: string[]; cap_add?: string[]; security_opt: string[]; tmpfs: string[];
    healthcheck?: { test?: unknown }; deploy?: { resources?: { limits?: { pids?: number } } };
    volumes: Array<{ target: string; source?: string; read_only?: boolean }>;
    build?: { context?: string };
    environment: Record<string, string>;
    secrets: Array<{ source: string }>;
    ports?: Array<{ target: number }>;
    user?: string;
    networks?: Record<string, unknown>;
    depends_on?: Record<string, { condition?: string }>;
  }
  let services: Record<string, Service>;
  let top: { services: Record<string, Service>; secrets: Record<string, unknown>; networks: Record<string, { internal?: boolean }> };

  beforeAll(() => {
    const secretsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm11-compose-'));
    for (const n of ['jwt_secret', 'superadmin_jwt_secret', 'crypto_secret', 'engine_api_key', 'engine_cert_password', 'agent_ca_key', 'agent_ca_cert', 'first_run_token', 'tls_cert', 'tls_key', 'offline_queue_key']) fs.writeFileSync(path.join(secretsDir, n), 'x');
    const out = execFileSync('docker', ['compose', 'config', '--format', 'json'], {
      cwd: ROOT, env: { ...process.env, SECRETS_DIR: secretsDir }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    });
    top = JSON.parse(out);
    services = top.services;
  });

  it('define los seis servicios', () => {
    expect(Object.keys(services).sort()).toEqual(['backend', 'db', 'db-migrate', 'frontend', 'proxy', 'python-engine']);
  });

  it('db-migrate (de un solo uso) tiene el mismo endurecimiento y solo la red de la BD', () => {
    const m = services['db-migrate'];
    expect(m.read_only).toBe(true);
    expect(m.cap_drop).toEqual(['ALL']);
    expect(m.security_opt).toContain('no-new-privileges:true');
    expect(m.cap_add ?? []).toEqual([]);
    expect(m.ports).toBeUndefined();
    expect(Object.keys(m.networks ?? {})).toEqual(['clinicsign-db']);
    expect(m.deploy?.resources?.limits?.pids).toBeGreaterThan(0);
  });

  it.each(['backend', 'python-engine', 'frontend', 'proxy', 'db'])('%s: solo lectura, sin capacidades, sin escalada de privilegios, healthcheck y límite de procesos', (name) => {
    const s = services[name];
    expect(s.read_only).toBe(true);
    expect(s.cap_drop).toEqual(['ALL']);
    expect(s.security_opt).toContain('no-new-privileges:true');
    expect(s.healthcheck?.test).toBeDefined();
    expect(s.deploy?.resources?.limits?.pids).toBeGreaterThan(0);
    expect(s.privileged).toBeFalsy();
  });

  it('solo el proxy recupera capacidades, y únicamente las cuatro que nginx necesita', () => {
    for (const name of ['backend', 'python-engine', 'frontend', 'db']) expect(services[name].cap_add ?? []).toEqual([]);
    expect([...(services.proxy.cap_add ?? [])].sort()).toEqual(['CHOWN', 'NET_BIND_SERVICE', 'SETGID', 'SETUID']);
  });

  it('los directorios escribibles son volúmenes de datos o tmpfs, nunca el código', () => {
    expect(services.backend.tmpfs).toContain('/tmp');
    const writable = services.backend.volumes.filter(v => !v.read_only).map(v => v.target).sort();
    expect(writable).toEqual(['/app/secrets', '/app/uploads']);
  });

  it('PostgreSQL: sin root, solo en una red interna con el backend y con datos en su volumen (PD-02)', () => {
    const db = services.db;
    expect(db.user).toBe('70:70');
    expect(Object.keys(db.networks ?? {})).toEqual(['clinicsign-db']);
    expect(top.networks['clinicsign-db'].internal).toBe(true);
    for (const name of ['python-engine', 'frontend', 'proxy']) expect(Object.keys(services[name].networks ?? {})).not.toContain('clinicsign-db');
    expect(services.backend.depends_on?.['db-migrate']?.condition).toBe('service_completed_successfully');
    expect(services['db-migrate'].depends_on?.db?.condition).toBe('service_healthy');
    expect(db.volumes.filter(v => !v.read_only).map(v => v.target)).toEqual(['/var/lib/postgresql/data', '/var/lib/pgbackrest']);
    expect(db.tmpfs).toEqual(expect.arrayContaining(['/tmp', '/var/run/postgresql']));
  });

  it('PostgreSQL archiva el WAL con pgBackRest en un repositorio cifrado y propio (T-02.5b)', () => {
    const db = services.db;
    expect(db.build?.context).toBe(path.join(ROOT, 'db'));
    const vol = db.volumes.find(v => v.target === '/var/lib/pgbackrest');
    expect(vol?.source).toMatch(/volumes\/pgbackrest$/);
    expect(db.healthcheck?.test).toEqual(['CMD', 'db-healthcheck']);
    const dockerfile = read('db/Dockerfile');
    expect(dockerfile).toMatch(/^FROM postgres:16-alpine$/m);
    expect(dockerfile).toContain('archive_mode=on');
    expect(dockerfile).toContain('archive_command=pgbackrest --stanza=clinicsign archive-push %p');
    const conf = read('db/pgbackrest.conf');
    expect(conf).toMatch(/^repo1-cipher-type=aes-256-cbc$/m);
    expect(conf).toMatch(/^repo1-retention-full=\d+$/m);
    expect(conf).toMatch(/^lock-path=\/tmp\//m);           // sistema de archivos de solo lectura
    expect(conf).toMatch(/^log-level-file=off$/m);
    expect(conf).not.toMatch(/cipher-pass/);                // la contraseña nunca va en la configuración
    expect(read('db/pgbackrest-wrapper.sh')).toContain('/run/secrets/pgbackrest_cipher_pass');
  });

  it('ningún servicio lleva secretos en variables de entorno (se verían con docker inspect)', () => {
    for (const [name, s] of Object.entries(services)) {
      for (const secret of [...SECRET_NAMES, ...DB_SECRET_VARS]) {
        expect({ servicio: name, variables: Object.keys(s.environment ?? {}) }).not.toEqual(
          expect.objectContaining({ variables: expect.arrayContaining([secret]) }));
      }
    }
  });

  it('los secretos se montan como archivos y backend/motor los leen de /run/secrets', () => {
    expect(Object.keys(top.secrets).sort()).toEqual(['agent_ca_cert', 'agent_ca_key', 'crypto_secret', 'db_app_password', 'db_password', 'engine_api_key', 'engine_cert_password', 'first_run_token', 'jwt_secret', 'offline_queue_key', 'pgbackrest_cipher_pass', 'superadmin_jwt_secret', 'tls_cert', 'tls_key']);
    const b = services.backend;
    // ADR-0011: el backend se conecta como clinicsign_app y NO tiene la contraseña del superusuario (db_password)
    expect(b.secrets.map(s => s.source).sort()).toEqual(['agent_ca_cert', 'agent_ca_key', 'crypto_secret', 'db_app_password', 'engine_api_key', 'first_run_token', 'jwt_secret', 'offline_queue_key', 'superadmin_jwt_secret', 'tls_cert']);
    expect(b.environment.DB_USER).toBe('clinicsign_app');
    expect(b.environment.DB_PASSWORD_FILE).toBe('/run/secrets/db_app_password');
    expect(services['db-migrate'].environment.DB_PASSWORD_FILE).toBe('/run/secrets/db_password');
    expect(services.db.secrets.map(s => s.source)).toEqual(['db_password', 'pgbackrest_cipher_pass']);
    expect(services.db.environment.POSTGRES_PASSWORD_FILE).toBe('/run/secrets/db_password');
    expect(b.environment.JWT_SECRET_FILE).toBe('/run/secrets/jwt_secret');
    expect(b.environment.CRYPTO_SECRET_FILE).toBe('/run/secrets/crypto_secret');
    expect(b.environment.ENGINE_API_KEY_FILE).toBe('/run/secrets/engine_api_key');
    // T-05.1/T-05.2: CA de agentes en el backend; el proxy solo recibe su certificado (público) para validar mTLS
    expect(b.environment.AGENT_CA_KEY_FILE).toBe('/run/secrets/agent_ca_key');
    expect(b.environment.AGENT_CA_CERT_FILE).toBe('/run/secrets/agent_ca_cert');
    expect(b.environment.FIRST_RUN_TOKEN_FILE).toBe('/run/secrets/first_run_token');
    expect(b.environment.TLS_CERT_FILE).toBe('/run/secrets/tls_cert');
    expect(b.environment.OFFLINE_QUEUE_KEY_FILE).toBe('/run/secrets/offline_queue_key');   // ADR-0016
    // T-06.1: el proxy recibe el certificado TLS (con su cadena) y su clave como secrets; el backend, solo el certificado
    expect(services.proxy.secrets.map(s => s.source)).toEqual(['agent_ca_cert', 'tls_cert', 'tls_key']);
    expect(services['python-engine'].environment.ENGINE_API_KEY_FILE).toBe('/run/secrets/engine_api_key');
    expect(services['python-engine'].environment.ENGINE_CERT_PASSWORD_FILE).toBe('/run/secrets/engine_cert_password');
  });

  it('el backend recibe PUBLIC_BASE_URL (el instalador del agente lo exige en producción)', () => {
    expect(Object.keys(services.backend.environment)).toContain('PUBLIC_BASE_URL');
  });

  it('solo el proxy publica puertos', () => {
    for (const name of ['backend', 'python-engine', 'frontend', 'db']) expect(services[name].ports).toBeUndefined();
    expect((services.proxy.ports ?? []).map(p => p.target).sort()).toEqual([443, 80]);
  });
});

describe('M11 · instalación y migración de secretos', () => {
  it('setup-install.sh guarda los secretos como archivos y no en el .env', () => {
    const script = read('setup-install.sh');
    for (const f of ['jwt_secret', 'superadmin_jwt_secret', 'crypto_secret', 'engine_api_key']) expect(script).toMatch(new RegExp(`write_secret(_once)? ${f}\\b`));
    expect(script).not.toMatch(/^JWT_SECRET=\$JWT_SECRET/m);
    expect(script).not.toMatch(/^CRYPTO_SECRET=\$CRYPTO_SECRET/m);
    expect(script).not.toMatch(/^ENGINE_API_KEY=\$ENGINE_API_KEY/m);
    expect(script).toContain('chmod 700 "$SECRETS_DIR"');
  });

  it('migrate-secrets.sh traslada los secretos del .env a archivos, conserva los existentes y es idempotente', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm11-migrate-'));
    try {
      fs.writeFileSync(path.join(tmp, '.env'), 'HTTP_PORT=80\nJWT_SECRET=jwt-viejo\nSUPERADMIN_JWT_SECRET=sa-viejo\nCRYPTO_SECRET=crypto-viejo\n');
      // T-06.1: certificado TLS de una instalación anterior, en el bind mount por defecto (SSL_CERTS_PATH)
      fs.mkdirSync(path.join(tmp, 'volumes', 'certs'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'volumes', 'certs', 'cert.pem'), 'CERTIFICADO-ANTIGUO');
      fs.writeFileSync(path.join(tmp, 'volumes', 'certs', 'key.pem'), 'CLAVE-ANTIGUA');
      const run = () => spawnSync('bash', [path.join(ROOT, 'scripts/migrate-secrets.sh'), '.env'], { cwd: tmp, encoding: 'utf8' });

      const first = run();
      expect(first.status).toBe(0);
      const sec = (n: string) => fs.readFileSync(path.join(tmp, 'secrets', n), 'utf8');
      expect(sec('jwt_secret')).toBe('jwt-viejo');
      expect(sec('crypto_secret')).toBe('crypto-viejo');          // CRYPTO_SECRET se conserva: cifra las contraseñas de los .p12
      expect(sec('engine_api_key')).toMatch(/^[0-9a-f]{64}$/);    // instalaciones anteriores a H5: se genera
      expect(sec('engine_cert_password')).toBe('');
      expect(sec('pgbackrest_cipher_pass')).toMatch(/^[0-9a-f]{64}$/); // anteriores a T-02.5b: se genera
      expect(sec('agent_ca_cert')).toContain('BEGIN CERTIFICATE');   // anteriores a T-05.1: se crea la CA de agentes
      expect(sec('agent_ca_key')).toContain('PRIVATE KEY');
      expect(sec('first_run_token')).toMatch(/^[0-9a-f]{64}$/);       // anteriores a T-09.1: se crea el token de /setup
      expect(sec('tls_cert')).toBe('CERTIFICADO-ANTIGUO');            // anteriores a T-06.1: se copia el certificado TLS
      expect(sec('tls_key')).toBe('CLAVE-ANTIGUA');
      expect(sec('offline_queue_key')).toContain('PRIVATE KEY');      // anteriores a PD-07: se crea la clave de la cola (ADR-0016)

      const env = fs.readFileSync(path.join(tmp, '.env'), 'utf8');
      expect(env).not.toMatch(/^(JWT_SECRET|SUPERADMIN_JWT_SECRET|CRYPTO_SECRET)=/m);
      expect(env).toContain('HTTP_PORT=80');
      expect(fs.readdirSync(tmp).some(f => f.startsWith('.env.bak.'))).toBe(true);
      expect(fs.statSync(path.join(tmp, 'secrets')).mode & 0o777).toBe(0o700);

      const key = sec('engine_api_key');
      const caCert = sec('agent_ca_cert');
      const queueKey = sec('offline_queue_key');
      expect(run().status).toBe(0);
      expect(sec('jwt_secret')).toBe('jwt-viejo');
      expect(sec('engine_api_key')).toBe(key);                    // no se regenera
      expect(sec('agent_ca_cert')).toBe(caCert);                  // la CA de agentes tampoco: invalidaría a los agentes registrados
      expect(sec('offline_queue_key')).toBe(queueKey);            // ni la de la cola: las firmas selladas ya no se podrían abrir
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('migrate-secrets.sh guarda los valores entre comillas o con fin de línea CRLF sin las comillas ni el \\r (AUDITORIA SEC-14)', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm11-migrate3-'));
    try {
      fs.writeFileSync(path.join(tmp, '.env'), 'JWT_SECRET="jwt con comillas"\r\nSUPERADMIN_JWT_SECRET=\'sa-simple\'\r\nCRYPTO_SECRET=crypto"interno"\r\n');
      const res = spawnSync('bash', [path.join(ROOT, 'scripts/migrate-secrets.sh'), '.env'], { cwd: tmp, encoding: 'utf8' });
      expect(res.status).toBe(0);
      const sec = (n: string) => fs.readFileSync(path.join(tmp, 'secrets', n), 'utf8');
      expect(sec('jwt_secret')).toBe('jwt con comillas');
      expect(sec('superadmin_jwt_secret')).toBe('sa-simple');
      expect(sec('crypto_secret')).toBe('crypto"interno"'); // solo se quitan las comillas que envuelven el valor
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('setup-install.sh no pisa secretos existentes ni abre los permisos de los PDF (AUDITORIA SEC-13)', () => {
    const script = read('setup-install.sh');
    expect(script).not.toMatch(/chmod -R 755/);
    for (const f of ['jwt_secret', 'superadmin_jwt_secret', 'crypto_secret', 'engine_api_key']) {
      expect(script).toMatch(new RegExp(`write_secret_once ${f}\\b`));
    }
  });

  it('migrate-secrets.sh aborta si falta un secreto imprescindible', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm11-migrate2-'));
    try {
      fs.writeFileSync(path.join(tmp, '.env'), 'HTTP_PORT=80\nJWT_SECRET=x\n');
      const res = spawnSync('bash', [path.join(ROOT, 'scripts/migrate-secrets.sh'), '.env'], { cwd: tmp, encoding: 'utf8' });
      expect(res.status).toBe(1);
      expect(res.stdout).toContain('SUPERADMIN_JWT_SECRET');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
