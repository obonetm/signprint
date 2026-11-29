import '../test-db';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { removeTestDb } from '../test-db';
import { api, prisma } from '../helpers';
import { buildInstallScript, isSafeBaseUrl } from '../../services/agent-installer.service';

/** Regresión de H4 / PoC P12: el instalador no puede alterarse con cabeceras y verifica el ejecutable. */
describe('H4 · instalador del agente (install.bat)', () => {
  let dir: string;
  const exe = () => path.join(dir, 'windows-agent.exe');
  const sha = (buf: Buffer) => crypto.createHash('sha256').update(buf).digest('hex');
  const ENV_KEYS = ['PUBLIC_BASE_URL', 'NODE_ENV', 'STANDALONE_MODE', 'AGENT_DOWNLOADS_DIR'] as const;
  const saved: Record<string, string | undefined> = {};

  beforeAll(() => {
    ENV_KEYS.forEach(k => { saved[k] = process.env[k]; });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-dl-'));
    process.env.AGENT_DOWNLOADS_DIR = dir;
  });
  beforeEach(() => {
    delete process.env.PUBLIC_BASE_URL;
    process.env.NODE_ENV = 'test';
    fs.writeFileSync(exe(), crypto.randomBytes(2048));
  });
  afterAll(async () => {
    ENV_KEYS.forEach(k => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k])));
    fs.rmSync(dir, { recursive: true, force: true });
    await prisma.$disconnect(); removeTestDb();
  });

  describe('P12: inyección por la cabecera Host', () => {
    it.each([
      'evil.example&calc.exe&rem',
      'a.com"&calc',
      'a.com%PATH%',
      'a.com|whoami',
      'a.com;rm',
      'a b.com',
      'a.com\\..\\x',
    ])('rechaza Host=%s con 400 y no genera script', async (host) => {
      const res = await api().get('/api/agent/install.bat').set('Host', host);
      expect(res.status).toBe(400);
      expect(res.text).not.toContain('calc');
      expect(res.headers['content-disposition']).toBeUndefined();
    });

    it('X-Forwarded-Proto no puede alterar el esquema (sin trust proxy se ignora)', async () => {
      const res = await api().get('/api/agent/install.bat').set('Host', '192.168.1.50:3000').set('X-Forwarded-Proto', 'https"&calc&"');
      expect(res.status).toBe(200);
      expect(res.text).not.toContain('calc');
      expect(res.text).toContain('http://192.168.1.50:3000/downloads/windows-agent.exe');
    });
  });

  describe('contenido del script', () => {
    it('es público (sin X-Tenant-Id) y todas las URL apuntan solo al servidor esperado', async () => {
      const res = await api().get('/api/agent/install.bat').set('Host', '192.168.1.50:3000');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('application/bat');
      expect(res.headers['content-disposition']).toContain('install-clinical-agent.bat');
      expect(res.headers['cache-control']).toBe('no-store');

      const urls = res.text.match(/https?:\/\/[^\s"]+/g) ?? [];
      expect(urls.length).toBeGreaterThan(0);
      for (const u of urls) expect(u.startsWith('http://192.168.1.50:3000')).toBe(true);
    });

    it('incluye el SHA-256 real del ejecutable y aborta si no coincide', async () => {
      const res = await api().get('/api/agent/install.bat').set('Host', 'servidor.local');
      expect(res.text).toContain(`set "EXPECTED_SHA256=${sha(fs.readFileSync(exe()))}"`);
      expect(res.text).toContain('certutil -hashfile');
      expect(res.text).toMatch(/if \/i not "!ACTUAL_SHA256!"=="!EXPECTED_SHA256!"[\s\S]*?del "!EXE!\.tmp"[\s\S]*?exit \/b 1/);
      // el ejecutable solo se instala (move) DESPUÉS de verificarlo
      expect(res.text.indexOf('certutil')).toBeLessThan(res.text.indexOf('move /y'));
    });

    it('el hash sigue al ejecutable: si cambia el archivo cambia el script', async () => {
      const first = await api().get('/api/agent/install.bat').set('Host', 'servidor.local');
      const changed = crypto.randomBytes(4096);
      fs.writeFileSync(exe(), changed);
      const future = new Date(Date.now() + 5000);
      fs.utimesSync(exe(), future, future);
      const second = await api().get('/api/agent/install.bat').set('Host', 'servidor.local');
      expect(second.text).toContain(sha(changed));
      expect(second.text).not.toBe(first.text);
    });

    it('pide ID de departamento y clave del agente validándolos como hexadecimales con expansión retardada', async () => {
      const res = await api().get('/api/agent/install.bat').set('Host', 'servidor.local');
      expect(res.text).toContain('set /p "AGENT_KEY=');
      expect(res.text).toMatch(/echo !TENANT_ID!\| findstr \/r \/x "\[0-9a-fA-F-\]/);
      expect(res.text).toMatch(/echo !AGENT_KEY!\| findstr \/r \/x "\[0-9a-fA-F\]/);
      expect(res.text).not.toMatch(/echo %(TENANT_ID|AGENT_KEY)%/);   // %VAR% se expandiría antes de validar
      expect(res.text).toContain('icacls');                            // la clave queda legible solo para quien instala
    });

    it('sin ejecutable disponible responde 404 (no genera un instalador que no puede funcionar)', async () => {
      fs.rmSync(exe());
      const res = await api().get('/api/agent/install.bat').set('Host', 'servidor.local');
      expect(res.status).toBe(404);
    });
  });

  describe('URL pública configurada', () => {
    it('en producción es obligatoria: sin PUBLIC_BASE_URL responde 503 aunque el Host sea válido', async () => {
      process.env.NODE_ENV = 'production';
      const res = await api().get('/api/agent/install.bat').set('Host', 'servidor.local');
      expect(res.status).toBe(503);
    });

    it('STANDALONE_MODE (modo retirado) ya no exime de PUBLIC_BASE_URL en producción', async () => {
      process.env.NODE_ENV = 'production';
      process.env.STANDALONE_MODE = 'true';
      const res = await api().get('/api/agent/install.bat').set('Host', '192.168.1.50:3000');
      expect(res.status).toBe(503);
    });

    it('con PUBLIC_BASE_URL se usa siempre esa URL e ignora el Host de la petición', async () => {
      process.env.NODE_ENV = 'production';
      process.env.PUBLIC_BASE_URL = 'https://clinicsign.hospital.local/';
      const res = await api().get('/api/agent/install.bat').set('Host', 'atacante.example');
      expect(res.status).toBe(200);
      expect(res.text).toContain('https://clinicsign.hospital.local/downloads/windows-agent.exe');
      expect(res.text).not.toContain('atacante');
    });

    it('una PUBLIC_BASE_URL mal formada o peligrosa es un error de configuración (500), nunca se escribe en el script', async () => {
      process.env.PUBLIC_BASE_URL = 'https://ok.local&calc';
      const res = await api().get('/api/agent/install.bat').set('Host', 'servidor.local');
      expect(res.status).toBe(500);
      expect(res.text).not.toContain('calc');
    });
  });

  describe('validación defensiva del generador', () => {
    const GOOD_HASH = 'a'.repeat(64);

    it.each([
      'http://a.com&calc', 'http://a.com"x', 'ftp://a.com', 'http://', 'http://a.com/ruta', 'http://a.com:99999x', 'javascript:alert(1)', '',
    ])('isSafeBaseUrl rechaza %p', (url) => {
      expect(isSafeBaseUrl(url)).toBe(false);
      expect(() => buildInstallScript({ baseUrl: url, sha256: GOOD_HASH })).toThrow();
    });

    it.each(['http://192.168.1.50:3000', 'https://firma.hospital.local', 'http://localhost', 'https://a-b.c.example:8443'])('isSafeBaseUrl acepta %s', (url) => {
      expect(isSafeBaseUrl(url)).toBe(true);
    });

    it.each(['', 'xyz', 'A'.repeat(64), 'a'.repeat(63), 'a'.repeat(64) + '&calc'])('rechaza un hash no hexadecimal %p', (hash) => {
      expect(() => buildInstallScript({ baseUrl: 'http://a.com', sha256: hash })).toThrow();
    });
  });
});
