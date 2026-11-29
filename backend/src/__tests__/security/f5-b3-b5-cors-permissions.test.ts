import '../test-db';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import request from 'supertest';
import { removeTestDb } from '../test-db';
import { prisma } from '../helpers';
import { isSameHostOrigin } from '../../lib/origin-policy';
import { applyPrivateUmask, ensurePrivateDir, findInsecureFiles } from '../../utils/secure-fs';
import { FilenameUtils } from '../../utils/filename.utils';
import { BiometricKeyService } from '../../services/biometric-key.service';

const ROOT = path.resolve(__dirname, '../../../..');
const mode = (p: string) => fs.statSync(p).mode & 0o777;

afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

describe('B3 · orígenes', () => {
  it('mismo host: compara también el puerto cuando la cabecera Host lo trae', () => {
    expect(isSameHostOrigin('http://192.168.1.20:3000', '192.168.1.20:3000')).toBe(true);
    expect(isSameHostOrigin('http://192.168.1.20:8080', '192.168.1.20:3000')).toBe(false);
    expect(isSameHostOrigin('http://192.168.1.20', '192.168.1.20:80')).toBe(true);
    expect(isSameHostOrigin('https://firma.hospital.local', 'firma.hospital.local')).toBe(true);   // detrás del proxy ($host)
    expect(isSameHostOrigin('https://otro.local', 'firma.hospital.local')).toBe(false);
  });

  // El modo standalone se retiró con PD-02: STANDALONE_MODE ya no amplía la lista de orígenes
  describe('lista de orígenes (sin excepciones por STANDALONE_MODE)', () => {
    let app: typeof import('../../app').app;
    const prev = { STANDALONE_MODE: process.env.STANDALONE_MODE, ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS };
    beforeAll(() => {
      process.env.STANDALONE_MODE = 'true';
      process.env.ALLOWED_ORIGINS = 'https://firma.example.org';
      jest.isolateModules(() => { app = jest.requireActual<typeof import('../../app')>('../../app').app; });
    });
    afterAll(() => {
      process.env.STANDALONE_MODE = prev.STANDALONE_MODE;
      process.env.ALLOWED_ORIGINS = prev.ALLOWED_ORIGINS;
    });
    const preflight = (origin: string) => request(app).options('/api/tenants/public').set('Origin', origin).set('Access-Control-Request-Method', 'GET');

    it('no refleja cualquier origen: una web externa recibe 403', async () => {
      const res = await preflight('https://evil.example');
      expect(res.status).toBe(403);
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('admite ALLOWED_ORIGINS', async () => {
      const res = await preflight('https://firma.example.org');
      expect(res.status).toBe(204);
      expect(res.headers['access-control-allow-origin']).toBe('https://firma.example.org');
    });

    it.each(['http://192.168.1.50:3000', 'http://10.0.0.5', 'https://172.20.1.1:8443', 'http://[fd12::1]'])(
      'un origen de la red local privada fuera de la lista recibe 403 (%s)', async (origin) => {
        const res = await preflight(origin);
        expect(res.status).toBe(403);
        expect(res.headers['access-control-allow-origin']).toBeUndefined();
      });

    it('el mismo nombre con otro puerto no cuenta como mismo host', async () => {
      const res = await request(app).options('/api/tenants/public').set('Host', 'tablet.example.org:3000')
        .set('Origin', 'http://tablet.example.org:4444').set('Access-Control-Request-Method', 'GET');
      expect(res.status).toBe(403);
    });

    it('el backend ya no sirve el frontend compilado: una ruta de la SPA responde 404', async () => {
      const res = await request(app).get('/admin');
      expect(res.status).toBe(404);
      expect(res.text).not.toContain('id="root"');
    });

    it('Socket.io usa la misma política (sin origin: true)', () => {
      const server = fs.readFileSync(path.join(ROOT, 'backend/src/server.ts'), 'utf8');
      expect(server).not.toMatch(/origin:\s*true/);
      expect(server).toContain('isOriginAllowed(origin)');
    });
  });
});

describe('B5 · permisos de lo que escribe el backend', () => {
  let dir: string;
  beforeAll(() => {
    applyPrivateUmask();   // como al importar app.ts
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b5-'));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('con el umask del proceso, un archivo creado sin `mode` (p. ej. por multer) queda en 0600 y un directorio en 0700', () => {
    const f = path.join(dir, 'subido.pdf');
    fs.writeFileSync(f, '%PDF');
    expect(mode(f)).toBe(0o600);
    fs.mkdirSync(path.join(dir, 'pending'));
    expect(mode(path.join(dir, 'pending'))).toBe(0o700);
  });

  it('ensurePrivateDir corrige un directorio existente con permisos abiertos', async () => {
    const d = path.join(dir, 'abierto');
    fs.mkdirSync(d);
    fs.chmodSync(d, 0o755);
    await ensurePrivateDir(d);
    expect(mode(d)).toBe(0o700);
  });

  it('la carpeta de PDF firmados queda en 0700', async () => {
    const tenantId = `b5-${Date.now()}`;
    try {
      const { completedDir } = await FilenameUtils.generateSignedFilename(tenantId);
      expect(mode(completedDir)).toBe(0o700);
    } finally {
      fs.rmSync(path.join(process.cwd(), 'uploads', tenantId), { recursive: true, force: true });
    }
  });

  it('la carpeta de claves biométricas queda en 0700 aunque existiera con 0755', () => {
    const keys = path.join(dir, 'keys');
    const prev = process.env.BIOMETRIC_KEYS_DIR;
    process.env.BIOMETRIC_KEYS_DIR = keys;
    try {
      // T-01.1: ya no hay clave privada en el servidor; la carpeta de claves sigue quedando en 0700
      fs.mkdirSync(keys, { recursive: true });
      fs.chmodSync(keys, 0o755);
      BiometricKeyService.init();
      expect(mode(keys)).toBe(0o700);
    } finally {
      process.env.BIOMETRIC_KEYS_DIR = prev;
    }
  });

  it('avisa al arrancar de copias .env.bak.* y de .env/license.key legibles por otros', () => {
    const d = path.join(dir, 'install');
    fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, '.env.bak.20261031120000'), 'JWT_SECRET=x');
    fs.writeFileSync(path.join(d, '.env'), 'A=1');
    fs.chmodSync(path.join(d, '.env'), 0o644);
    fs.writeFileSync(path.join(d, 'license.key'), '{}');
    fs.chmodSync(path.join(d, 'license.key'), 0o600);
    const warnings = findInsecureFiles([d, d]);
    expect(warnings).toHaveLength(2);
    expect(warnings.join('\n')).toMatch(/\.env\.bak\.20261031120000/);
    expect(warnings.join('\n')).toMatch(/\.env es legible.*chmod 600/);
    expect(findInsecureFiles([path.join(dir, 'no-existe')])).toEqual([]);
  });
});

describe('B5 · permisos de secrets/ en la instalación', () => {
  /** Ejecuta secure_secret con un chown simulado (instalación con sudo) o que falla (sin sudo). */
  const runSecure = (chownOk: boolean) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'b5-secrets-'));
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'chown'), `#!/bin/sh\nexit ${chownOk ? 0 : 1}\n`, { mode: 0o755 });
    const secrets = path.join(tmp, 'secrets');
    fs.mkdirSync(secrets);
    const names = ['jwt_secret', 'engine_api_key', 'engine_cert_password'];
    for (const n of names) fs.writeFileSync(path.join(secrets, n), 'x', { mode: 0o644 });
    const script = `. "${path.join(ROOT, 'scripts/secret-perms.sh')}"; for f in ${names.map(n => `"${path.join(secrets, n)}"`).join(' ')}; do secure_secret "$f"; done`;
    const res = spawnSync('bash', ['-c', script], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' });
    const modes = Object.fromEntries(names.map(n => [n, mode(path.join(secrets, n))]));
    fs.rmSync(tmp, { recursive: true, force: true });
    return { res, modes };
  };

  it('con sudo: 0600 para cada contenedor y 0640 para la clave compartida backend/motor', () => {
    const { res, modes } = runSecure(true);
    expect(res.status).toBe(0);
    expect(modes).toEqual({ jwt_secret: 0o600, engine_api_key: 0o640, engine_cert_password: 0o600 });
  });

  it('sin sudo: 0644 (para que los contenedores arranquen) y un aviso', () => {
    const { res, modes } = runSecure(false);
    expect(modes.jwt_secret).toBe(0o644);
    expect(res.stdout).toMatch(/sudo/);
  });

  it('setup-install.sh y migrate-secrets.sh usan secure_secret y el directorio 0700', () => {
    for (const f of ['setup-install.sh', 'scripts/migrate-secrets.sh']) {
      const script = fs.readFileSync(path.join(ROOT, f), 'utf8');
      expect(script).toContain('secret-perms.sh');
      expect(script).toContain('secure_secret');
      expect(script).toContain('chmod 700 "$SECRETS_DIR"');
      expect(script).not.toMatch(/chmod 644 "\$SECRETS_DIR/);
    }
  });
});
