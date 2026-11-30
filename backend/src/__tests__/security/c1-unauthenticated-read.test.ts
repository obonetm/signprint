import '../test-db';
import bcrypt from 'bcryptjs';
import { removeTestDb } from '../test-db';
import { api, deviceTokenFor, makeTenant, makeUser, prisma, sessionFor, jsonOf } from '../helpers';

/** Regresión de C1 / PoC P1–P4: el id de departamento (público) no es una credencial. */
describe('C1 · lectura sin autenticar', () => {
  let a: Awaited<ReturnType<typeof makeTenant>>;
  let b: Awaited<ReturnType<typeof makeTenant>>;
  let nurseB: Awaited<ReturnType<typeof makeUser>>;

  beforeAll(async () => {
    a = await makeTenant();
    b = await makeTenant();
    nurseB = await makeUser(b.tenant.id, 'nurse', { operatorId: 'B-ENF' });
    await makeUser(b.tenant.id, 'IT', { operatorId: 'B-IT' });
    await prisma.document.create({
      data: {
        tenantId: b.tenant.id, originPc: 'PC-B-01', filename: 'consentimiento.pdf',
        extractedMetadata: jsonOf({ DNI: '12345678Z', APELLIDO1: 'MARTINEZ', NOMBRE: 'LUCIA', NHC: '99887' }),
      },
    });
  });

  afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

  it('P2: GET /api/documents con solo X-Tenant-Id es 401 y no devuelve datos de pacientes', async () => {
    const res = await api().get('/api/documents').set('X-Tenant-Id', b.tenant.id);
    expect(res.status).toBe(401);
    expect(JSON.stringify(res.body)).not.toContain('12345678Z');
  });

  it('P3: GET /api/users sin token de dispositivo ni sesión es 401', async () => {
    const res = await api().get('/api/users').set('X-Tenant-Id', b.tenant.id);
    expect(res.status).toBe(401);
  });

  it('P3: con token de dispositivo solo se devuelven id, operatorId y nombre (sin roles)', async () => {
    const device = await deviceTokenFor(b.tenant.slug, b.password);
    const res = await api().get('/api/users').set('X-Tenant-Id', b.tenant.id).set('X-Device-Token', device);
    expect(res.status).toBe(200);
    // ADR-0018: el «IT» de la prueba es una cuenta SuperAdmin; en la lista solo aparece el profesional
    expect(res.body.length).toBe(1);
    for (const u of res.body) {
      expect(Object.keys(u).sort()).toEqual(['id', 'name', 'operatorId']);
    }
  });

  it('con sesión de profesional se devuelve la lista completa, nunca el hash del PIN', async () => {
    const token = await sessionFor(b.tenant, b.password, 'B-ENF', nurseB.pin);
    const res = await api().get('/api/users').set('X-Tenant-Id', b.tenant.id).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body[0]).toHaveProperty('role');
    expect(JSON.stringify(res.body)).not.toMatch(/\$2[aby]\$/);
  });

  it('P4: el login de departamento emite un token de dispositivo (antes solo devolvía el id público)', async () => {
    const res = await api().post('/api/tenants/login').send({ slug: a.tenant.slug, password: a.password });
    expect(res.status).toBe(200);
    expect(typeof res.body.deviceToken).toBe('string');
  });

  it('el token de dispositivo de un departamento no vale en otro', async () => {
    const deviceA = await deviceTokenFor(a.tenant.slug, a.password);
    const res = await api().get('/api/users').set('X-Tenant-Id', b.tenant.id).set('X-Device-Token', deviceA);
    expect(res.status).toBe(401);
  });

  it('POST /api/users/login sin token de dispositivo es 401 (no se puede probar PINs solo con el id)', async () => {
    const res = await api().post('/api/users/login').set('X-Tenant-Id', b.tenant.id).send({ operatorId: 'B-ENF', pin: nurseB.pin });
    expect(res.status).toBe(401);
  });

  it('cambiar la contraseña del departamento invalida los tokens de dispositivo emitidos', async () => {
    const device = await deviceTokenFor(b.tenant.slug, b.password);
    await prisma.tenant.update({ where: { id: b.tenant.id }, data: { password: await bcrypt.hash('nueva-clave-77', 4) } });
    const res = await api().get('/api/users').set('X-Tenant-Id', b.tenant.id).set('X-Device-Token', device);
    expect(res.status).toBe(401);
  });

  it('un token de dispositivo no sirve como sesión de profesional (documentos siguen en 401)', async () => {
    const device = await deviceTokenFor(a.tenant.slug, a.password);
    const res = await api().get('/api/documents').set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${device}`);
    expect(res.status).toBe(401);
  });
});
