import '../test-db';
import bcrypt from 'bcryptjs';
import express from 'express';
import request from 'supertest';
import { removeTestDb } from '../test-db';
import { api, deviceTokenFor, makeTenant, makeUser, prisma } from '../helpers';
import { createLoginLimiter } from '../../middlewares/login-limiter';

/** Regresión de H1 / PoC P5: sin límite de intentos se podía adivinar un PIN de 4 dígitos. */
describe('H1 · fuerza bruta', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let device: string;

  const login = (operatorId: string, pin: string) =>
    api().post('/api/users/login').set('X-Tenant-Id', t.tenant.id).set('X-Device-Token', device).send({ operatorId, pin });

  beforeAll(async () => {
    t = await makeTenant();
    device = await deviceTokenFor(t.tenant.slug, t.password);
  });
  afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

  it('P5: el barrido de PINs 4800–4830 se bloquea antes de llegar al PIN correcto (4821)', async () => {
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'VICTIMA', pin: '4821' });
    const statuses: number[] = [];
    for (let n = 4800; n <= 4830; n++) {
      const res = await login('VICTIMA', String(n));
      statuses.push(res.status);
      if (res.status === 200) break;
    }
    expect(statuses).not.toContain(200);                 // nunca se llega a adivinar
    expect(statuses.slice(0, 4)).toEqual([401, 401, 401, 401]);
    expect(statuses[4]).toBe(429);                        // al 5º fallo la cuenta se bloquea
    expect(statuses.slice(4).every(s => s === 429)).toBe(true);
  });

  it('bloqueada: ni siquiera el PIN correcto entra, y se informa de cuánto esperar', async () => {
    const res = await login('VICTIMA', '4821');
    expect(res.status).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(res.body.error).toMatch(/bloqueada/i);
  });

  it('al expirar el bloqueo vuelve a entrar y el contador se reinicia', async () => {
    await prisma.user.updateMany({ where: { operatorId: 'VICTIMA' }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    const ok = await login('VICTIMA', '4821');
    expect(ok.status).toBe(200);
    const row = await prisma.user.findFirstOrThrow({ where: { operatorId: 'VICTIMA' } });
    expect(row.failedAttempts).toBe(0);
    expect(row.lockedUntil).toBeNull();
  });

  it('los fallos deben ser consecutivos: un acierto intermedio reinicia la cuenta', async () => {
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'NORMAL', pin: '1357' });
    for (let i = 0; i < 3; i++) expect((await login('NORMAL', '0000')).status).toBe(401);
    expect((await login('NORMAL', '1357')).status).toBe(200);
    for (let i = 0; i < 3; i++) expect((await login('NORMAL', '0000')).status).toBe(401);   // 3, no 6: no se bloquea
    expect((await login('NORMAL', '1357')).status).toBe(200);
  });

  it('el bloqueo se endurece: tras 10 fallos la espera es mayor que tras 5', async () => {
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'PERSISTENTE', pin: '2468' });
    const waits: number[] = [];
    for (let i = 0; i < 10; i++) {
      const res = await login('PERSISTENTE', '0000');
      if (res.status === 429 && (i === 4 || i === 9)) waits.push(res.body.retryAfterSeconds);
      if (i === 4) await prisma.user.updateMany({ where: { operatorId: 'PERSISTENTE' }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    }
    expect(waits.length).toBe(2);
    expect(waits[1]).toBeGreaterThan(waits[0]);
  });

  it('un usuario inexistente responde igual que un PIN erróneo (no revela qué cuentas existen)', async () => {
    const ghost = await login('NO-EXISTE', '1234');
    const wrong = await login('NORMAL', '9999');
    expect(ghost.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(ghost.body).toEqual(wrong.body);
  });

  it('restablecer el PIN desbloquea la cuenta', async () => {
    const u = await makeUser(t.tenant.id, 'nurse', { operatorId: 'BLOQUEADO', pin: '1212' });
    for (let i = 0; i < 5; i++) await login('BLOQUEADO', '0000');
    expect((await login('BLOQUEADO', '1212')).status).toBe(429);

    const { UserService } = await import('../../services/user.service');
    // Como lo llamaría la ruta de IT: dentro del contexto del departamento (RLS, ADR-0011)
    const { runAsTenant } = await import('../../lib/tenant-context');
    await runAsTenant(t.tenant.id, () => UserService.updateUser(u.user.id, { pin: '3434' }, t.tenant.id));
    expect((await login('BLOQUEADO', '3434')).status).toBe(200);
  });

  describe('SuperAdmin', () => {
    it('se bloquea igual tras 5 contraseñas erróneas', async () => {
      await prisma.superAdmin.create({ data: { username: 'root', name: 'Root', password: await bcrypt.hash('Correcta-123', 4) } });
      const codes: number[] = [];
      for (let i = 0; i < 5; i++) codes.push((await api().post('/api/superadmin/login').send({ username: 'root', password: 'mala' })).status);
      expect(codes).toEqual([401, 401, 401, 401, 429]);
      expect((await api().post('/api/superadmin/login').send({ username: 'root', password: 'Correcta-123' })).status).toBe(429);
    });
  });

  describe('limitador por IP', () => {
    const buildApp = () => {
      const app = express();
      app.use(express.json());
      app.post('/login', createLoginLimiter({ max: 3 }), (req, res) => (req.body.ok ? res.json({ ok: true }) : res.status(401).json({ error: 'no' })));
      return app;
    };

    it('tras N fallos desde la misma IP responde 429 aunque cambie la cuenta', async () => {
      const app = buildApp();
      const codes: number[] = [];
      for (let i = 0; i < 5; i++) codes.push((await request(app).post('/login').send({ ok: false, user: `u${i}` })).status);
      expect(codes).toEqual([401, 401, 401, 429, 429]);
    });

    it('los accesos correctos no consumen el cupo', async () => {
      const app = buildApp();
      for (let i = 0; i < 10; i++) expect((await request(app).post('/login').send({ ok: true })).status).toBe(200);
      expect((await request(app).post('/login').send({ ok: false })).status).toBe(401);
    });
  });
});
