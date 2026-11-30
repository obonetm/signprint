import '../test-db';
import { removeTestDb } from '../test-db';
import { api, deviceTokenFor, makeTenant, makeUser, prisma, sessionFor } from '../helpers';
import { isValidPin, PIN_MAX_LENGTH, PIN_MIN_LENGTH } from '../../constants';
import { UserService } from '../../services/user.service';

/** Regresión: el servidor valida el formato del PIN (solo dígitos, longitud configurable) en alta, cambio y login. */
describe('regla única del PIN en el servidor', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let itToken: string;
  let device: string;

  const create = (body: Record<string, unknown>) =>
    api().post('/api/users').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${itToken}`).send(body);
  const update = (id: string, body: Record<string, unknown>) =>
    api().put(`/api/users/${id}`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${itToken}`).send(body);
  const login = (operatorId: string, pin: unknown) =>
    api().post('/api/users/login').set('X-Tenant-Id', t.tenant.id).set('X-Device-Token', device).send({ operatorId, pin });

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'IT', { operatorId: 'L3-IT', pin: '1357' });
    itToken = await sessionFor(t.tenant, t.password, 'L3-IT', '1357');
    device = await deviceTokenFor(t.tenant.slug, t.password);
  });
  afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

  it('la regla por defecto admite 4 y 6 dígitos y nada que no sean dígitos', () => {
    expect(PIN_MIN_LENGTH).toBeLessThanOrEqual(4);
    expect(PIN_MAX_LENGTH).toBeGreaterThanOrEqual(6);
    for (const ok of ['1234', '123456', '0000']) expect(isValidPin(ok)).toBe(true);
    for (const bad of ['', '123', '12a4', ' 1234', '1234 ', '１２３４', '1'.repeat(PIN_MAX_LENGTH + 1), 1234, null, undefined]) {
      expect(isValidPin(bad)).toBe(false);
    }
  });

  it('alta: sin PIN ya no se crea con 1234 por defecto; formato inválido → 400', async () => {
    for (const pin of [undefined, '', '123', 'abcd', '12.4', '123456789']) {
      const res = await create({ operatorId: `MAL-${String(pin)}`, name: 'x', category: 'nurse', ...(pin === undefined ? {} : { pin }) });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/dígitos/);
    }
    expect(await prisma.user.count({ where: { tenantId: t.tenant.id, operatorId: { startsWith: 'MAL-' } } })).toBe(0);
  });

  it('alta con 4 y con 6 dígitos funciona, y se puede entrar con ese PIN', async () => {
    expect((await create({ operatorId: 'L3-4', name: 'x', category: 'nurse', pin: '2468' })).status).toBe(201);
    expect((await create({ operatorId: 'L3-6', name: 'x', category: 'nurse', pin: '246813' })).status).toBe(201);
    expect((await login('L3-4', '2468')).status).toBe(200);
    expect((await login('L3-6', '246813')).status).toBe(200);
  });

  it('cambio: un PIN inválido → 400 y el anterior sigue valiendo; sin PIN no se cambia', async () => {
    const { user } = await makeUser(t.tenant.id, 'nurse', { operatorId: 'L3-CAMBIO', pin: '1111' });
    const bad = await update(user.id, { pin: '11a1' });
    expect(bad.status).toBe(400);
    expect((await login('L3-CAMBIO', '1111')).status).toBe(200);

    expect((await update(user.id, { name: 'Renombrado' })).status).toBe(200);
    expect((await login('L3-CAMBIO', '1111')).status).toBe(200);

    expect((await update(user.id, { pin: '987654' })).status).toBe(200);
    expect((await login('L3-CAMBIO', '987654')).status).toBe(200);
    await expect(UserService.updateUser(user.id, { pin: '12' }, t.tenant.id)).rejects.toMatchObject({ statusCode: 400 });
  });

  it('login: un PIN mal formado → 400 sin consultar la cuenta ni contar como intento fallido', async () => {
    const { user } = await makeUser(t.tenant.id, 'nurse', { operatorId: 'L3-LOGIN', pin: '4321' });
    for (const pin of ['abcd', '12', '1234567890', '43 21']) {
      const res = await login('L3-LOGIN', pin);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_PIN');
    }
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.failedAttempts).toBe(0);
    expect((await login('L3-LOGIN', '4321')).status).toBe(200);
  });
});
