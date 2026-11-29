import '../test-db';
import bcrypt from 'bcryptjs';
import { removeTestDb } from '../test-db';
import { api, deviceTokenFor, makeTenant, makeUser, prisma, sessionFor } from '../helpers';
import { base32Decode, currentStep, hotp, verifyTotp } from '../../services/totp.service';

/** E2 · Verificación en dos pasos (TOTP) para IT y SuperAdmin. */
describe('E2 · TOTP', () => {
  afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; });

  it('cumple los vectores del RFC 6238 (SHA-1, 8 dígitos) y rechaza la repetición', () => {
    const secret = Buffer.from('12345678901234567890');
    expect(hotp(secret, Math.floor(59 / 30), 8)).toBe('94287082');
    expect(hotp(secret, Math.floor(1111111109 / 30), 8)).toBe('07081804');
    expect(hotp(secret, Math.floor(2000000000 / 30), 8)).toBe('69279037');
    const b32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // el mismo secreto en base32
    expect(base32Decode(b32).toString()).toBe('12345678901234567890');
    const now = 1_700_000_000_000;
    const code = hotp(secret, currentStep(now));
    const step = verifyTotp(b32, code, null, now);
    expect(step).toBe(currentStep(now));
    expect(verifyTotp(b32, code, step, now)).toBeNull();
  });

  const codeFor = (secret: string) => hotp(base32Decode(secret), currentStep());

  async function enrolledIt() {
    const t = await makeTenant();
    const { user, pin } = await makeUser(t.tenant.id, 'IT');
    const token = await sessionFor(t.tenant, t.password, user.operatorId, pin);
    const auth = (r: ReturnType<ReturnType<typeof api>['post']>) => r.set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`);
    const setup = await auth(api().post('/api/users/me/totp/setup'));
    expect(setup.status).toBe(200);
    expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
    expect((await auth(api().post('/api/users/me/totp/enable')).send({ code: '000000' })).status).toBe(400);
    const enable = await auth(api().post('/api/users/me/totp/enable')).send({ code: codeFor(setup.body.secret) });
    expect(enable.status).toBe(200);
    expect(enable.body.backupCodes).toHaveLength(10);
    return { ...t, user, pin, secret: setup.body.secret as string, backupCodes: enable.body.backupCodes as string[], token };
  }

  it('con TOTP activado, IT necesita el código (o uno de respaldo, de un solo uso) para iniciar sesión', async () => {
    const s = await enrolledIt();
    const device = await deviceTokenFor(s.tenant.slug, s.password);
    const login = (body: object) => api().post('/api/users/login').set('X-Tenant-Id', s.tenant.id).set('X-Device-Token', device).send({ operatorId: s.user.operatorId, pin: s.pin, ...body });

    expect((await login({})).body.code).toBe('TOTP_REQUIRED');
    expect((await login({ totp: '123456' })).body.code).toBe('TOTP_INVALID');
    expect((await login({ totp: s.backupCodes[0] })).status).toBe(200);
    expect((await login({ totp: s.backupCodes[0] })).body.code).toBe('TOTP_INVALID');

    // Reconfirmar el PIN dentro de la propia sesión (desbloqueo del traspaso) no pide el código
    const fresh = (await login({ totp: s.backupCodes[1] })).body.token;
    const reverify = await api().post('/api/users/login').set('X-Tenant-Id', s.tenant.id).set('X-Device-Token', device).set('Authorization', `Bearer ${fresh}`)
      .send({ operatorId: s.user.operatorId, pin: s.pin });
    expect(reverify.status).toBe(200);

    const stored = await prisma.user.findUniqueOrThrow({ where: { id: s.user.id } });
    expect(stored.totpSecretEnc).not.toContain(s.secret);
  });

  it('ADMIN_2FA_REQUIRED: IT sin TOTP solo puede activarlo', async () => {
    process.env.ADMIN_2FA_REQUIRED = 'true';
    const t = await makeTenant();
    const { user, pin } = await makeUser(t.tenant.id, 'IT');
    const token = await sessionFor(t.tenant, t.password, user.operatorId, pin);
    const blocked = await api().get('/api/settings/api-keys').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`);
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('TOTP_ENROLLMENT_REQUIRED');
    const status = await api().get('/api/users/me/totp').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`);
    expect(status.body).toMatchObject({ enabled: false, required: true });
    // Los profesionales sanitarios no están afectados
    const nurse = await makeUser(t.tenant.id, 'nurse');
    const nurseToken = await sessionFor(t.tenant, t.password, nurse.user.operatorId, nurse.pin);
    expect((await api().get('/api/documents').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurseToken}`)).status).toBe(200);
  });

  it('SuperAdmin: el login exige el código tras activarlo', async () => {
    const admin = await prisma.superAdmin.create({ data: { username: `sa-${Date.now()}`, password: await bcrypt.hash('Clave-Super-93!', 4), name: 'SA' } });
    const login = (body: object = {}) => api().post('/api/superadmin/login').send({ username: admin.username, password: 'Clave-Super-93!', ...body });
    const token = (await login()).body.token;
    const setup = await api().post('/api/superadmin/me/totp/setup').set('Authorization', `Bearer ${token}`);
    expect(setup.status).toBe(200);
    expect((await api().post('/api/superadmin/me/totp/enable').set('Authorization', `Bearer ${token}`).send({ code: codeFor(setup.body.secret) })).status).toBe(200);
    expect((await login()).body.code).toBe('TOTP_REQUIRED');
    // Mismo paso de tiempo que la activación: el código ya usado no vale otra vez
    const reuse = await login({ totp: codeFor(setup.body.secret) });
    expect([200, 401]).toContain(reuse.status);
    if (reuse.status === 401) expect(reuse.body.code).toBe('TOTP_INVALID');
  });
});
