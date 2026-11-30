import '../test-db';
import fs from 'fs';
import os from 'os';
import path from 'path';
import bcrypt from 'bcryptjs';
import { removeTestDb } from '../test-db';
import { api, deviceTokenFor, prisma } from '../helpers';
import appPrisma from '../../lib/prisma';
import { seedInitialData } from '../../seed/initial-data';
import { FIRST_RUN_TOKEN_TTL_MS } from '../../services/first-run-setup.service';

/**
 * T-09.1: configuración inicial con token de un solo uso, sin secretos en el log.
 * Aceptación del plan: ningún patrón de contraseña en la salida del primer arranque; /setup ya usado → 404.
 */

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinicsign-setup-'));
const tokenFile = path.join(dir, 'first_run_token');
const TOKEN = 'a'.repeat(16) + Buffer.from('token-de-prueba-t09-1-unico').toString('hex');
const SA_PASSWORD = 'SuperAdmin-Fuerte-9183';
const TENANT_PASSWORD = 'Departamento-7741-x';
const IT_PIN = '583920';

const writeToken = (ageMs = 0) => {
  fs.writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
  const when = new Date(Date.now() - ageMs);
  fs.utimesSync(tokenFile, when, when);
};
const body = (overrides: Record<string, unknown> = {}) => ({
  token: TOKEN, username: 'jefa-it', password: SA_PASSWORD, tenantPassword: TENANT_PASSWORD, itPin: IT_PIN, ...overrides,
});

const previousTokenFile = process.env.FIRST_RUN_TOKEN_FILE;
beforeAll(() => { process.env.FIRST_RUN_TOKEN_FILE = tokenFile; });
afterAll(async () => {
  if (previousTokenFile === undefined) delete process.env.FIRST_RUN_TOKEN_FILE; else process.env.FIRST_RUN_TOKEN_FILE = previousTokenFile;
  fs.rmSync(dir, { recursive: true, force: true });
  await prisma.$disconnect();
  removeTestDb();
});

/** Captura todo lo que se escribe en stdout/stderr y en console durante `fn`. */
async function captureOutput(fn: () => Promise<unknown>): Promise<string> {
  const chunks: string[] = [];
  const grab = (chunk: unknown) => { chunks.push(typeof chunk === 'string' ? chunk : Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)); return true; };
  const spies = [
    jest.spyOn(process.stdout, 'write').mockImplementation(grab as typeof process.stdout.write),
    jest.spyOn(process.stderr, 'write').mockImplementation(grab as typeof process.stderr.write),
    ...(['log', 'info', 'warn', 'error', 'debug'] as const).map(m => jest.spyOn(console, m).mockImplementation((...args: unknown[]) => { chunks.push(args.map(String).join(' ')); })),
  ];
  try { await fn(); } finally { spies.forEach(s => s.mockRestore()); }
  return chunks.join('\n');
}

describe('T-09.1 · primer arranque sin secretos en el log', () => {
  it('la siembra no escribe ni devuelve ningún secreto y deja /setup pendiente', async () => {
    const output = await captureOutput(async () => {
      const result = await seedInitialData(appPrisma, { env: {}, log: (m) => console.log(m) });
      expect(result).toEqual({ setupPending: true });
    });
    expect(output).not.toMatch(/contrase(ñ|n)a\s*[:=]|password\s*[:=]|PIN\s*[:=]|secret\s*[:=]/i);
    expect(output).not.toMatch(/CREDENCIALES INICIALES/);
    expect(await prisma.superAdmin.count()).toBe(0);
  });
});

describe('T-09.1 · /api/setup', () => {
  it('sin archivo de token responde 404', async () => {
    if (fs.existsSync(tokenFile)) fs.rmSync(tokenFile);
    expect((await api().get('/api/setup')).status).toBe(404);
    expect((await api().post('/api/setup').send(body())).status).toBe(404);
  });

  it('con el token caducado (más de 1 h) responde 404', async () => {
    writeToken(FIRST_RUN_TOKEN_TTL_MS + 60_000);
    expect((await api().get('/api/setup')).status).toBe(404);
    expect((await api().post('/api/setup').send(body())).status).toBe(404);
  });

  it('con el token vigente informa de la caducidad, sin devolver el token', async () => {
    writeToken();
    const res = await api().get('/api/setup');
    expect(res.status).toBe(200);
    expect(res.body.available).toBe(true);
    expect(Date.parse(res.body.expiresAt)).toBeGreaterThan(Date.now());
    expect(JSON.stringify(res.body)).not.toContain(TOKEN);
  });

  it('rechaza un token incorrecto (403) y no crea nada', async () => {
    const res = await api().post('/api/setup').send(body({ token: 'b'.repeat(64) }));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('SETUP_INVALID_TOKEN');
    expect(await prisma.superAdmin.count()).toBe(0);
  });

  it('rechaza secretos débiles o mal formados (400) y no crea nada', async () => {
    for (const bad of [
      body({ password: 'corta' }),
      body({ tenantPassword: 'corta' }),
      body({ tenantPassword: SA_PASSWORD }),
      body({ itPin: '12' }),
      body({ username: 'x' }),
    ]) {
      const res = await api().post('/api/setup').send(bad);
      expect(res.status).toBe(400);
    }
    expect(await prisma.superAdmin.count()).toBe(0);
  });

  it('con el token correcto crea el SuperAdmin y fija los secretos del departamento y del perfil IT, sin escribirlos en el log', async () => {
    let status = 0;
    const output = await captureOutput(async () => {
      status = (await api().post('/api/setup').send(body())).status;
    });
    expect(status).toBe(201);
    for (const secret of [TOKEN, SA_PASSWORD, TENANT_PASSWORD, IT_PIN]) expect(output).not.toContain(secret);

    const sa = await prisma.superAdmin.findUniqueOrThrow({ where: { username: 'jefa-it' } });
    expect(await bcrypt.compare(SA_PASSWORD, sa.password)).toBe(true);
    expect(sa.mustChangeSecret).toBe(false);

    // El SuperAdmin entra con su contraseña
    const login = await api().post('/api/superadmin/login').send({ username: 'jefa-it', password: SA_PASSWORD });
    expect(login.status).toBe(200);

    // El departamento por defecto y el perfil IT, con los secretos elegidos
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'departamento-it' } });
    expect(tenant.mustChangeSecret).toBe(false);
    const device = await deviceTokenFor('departamento-it', TENANT_PASSWORD);
    const itLogin = await api().post('/api/users/login').set('X-Tenant-Id', tenant.id).set('X-Device-Token', device).send({ operatorId: 'IT-ADMIN', pin: IT_PIN });
    expect(itLogin.status).toBe(200);

    // Queda en la auditoría, sin ningún secreto en la descripción
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: tenant.id, eventType: 'SECRET_CHANGED', operatorId: 'SUPERADMIN:jefa-it' } });
    for (const secret of [TOKEN, SA_PASSWORD, TENANT_PASSWORD, IT_PIN]) expect(entry.description).not.toContain(secret);
  });

  it('una vez usado, /setup responde 404 aunque el token siga en disco y sea vigente', async () => {
    writeToken();
    expect((await api().get('/api/setup')).status).toBe(404);
    const again = await api().post('/api/setup').send(body({ username: 'intruso', password: 'Otra-Clave-Fuerte-1' }));
    expect(again.status).toBe(404);
    expect(await prisma.superAdmin.count()).toBe(1);
  });
});
