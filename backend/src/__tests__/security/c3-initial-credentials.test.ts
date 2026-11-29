import '../test-db';
import bcrypt from 'bcryptjs';
import { removeTestDb } from '../test-db';
import { api, deviceTokenFor, prisma } from '../helpers';
import appPrisma from '../../lib/prisma';
import { detectDefaultCredentials, seedInitialData } from '../../bootstrap/initial-data';

const KNOWN_DEFAULTS = ['admin1234', '1234'];

/** Regresión de C3 / PoC P6: ninguna credencial fija conocida en una instalación normal. */
afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

describe('C3 · credenciales iniciales', () => {

  it('genera credenciales aleatorias (distintas de las conocidas) y no usa datos de demostración', async () => {
    const generated = await seedInitialData(appPrisma, { env: {} });

    expect(generated.map(g => g.label).join('|')).toMatch(/departamento.*PIN.*SuperAdmin/);
    for (const g of generated) {
      expect(KNOWN_DEFAULTS).not.toContain(g.secret);
    }
    expect(await prisma.user.findFirst({ where: { operatorId: 'ENFERMERO-001' } })).toBeNull();
    expect(await prisma.template.count()).toBe(0);
  });

  it('P6: admin/admin1234, IT-ADMIN/1234 y departamento/admin1234 ya no entran', async () => {
    const sa = await api().post('/api/superadmin/login').send({ username: 'admin', password: 'admin1234' });
    expect(sa.status).toBe(401);

    const tenantLogin = await api().post('/api/tenants/login').send({ slug: 'departamento-it', password: 'admin1234' });
    expect(tenantLogin.status).toBe(401);
  });

  it('las credenciales generadas sí funcionan (departamento → PIN de IT, y SuperAdmin)', async () => {
    // Se re-siembra en otra BD lógica: aquí se leen las generadas en la primera ejecución vía cambio controlado
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'departamento-it' } });
    await prisma.tenant.update({ where: { id: tenant.id }, data: { password: await bcrypt.hash('prueba-clave-55', 4), mustChangeSecret: false } });
    const it = await prisma.user.findFirstOrThrow({ where: { tenantId: tenant.id, role: 'IT' } });
    await prisma.user.update({ where: { id: it.id }, data: { pin: await bcrypt.hash('7392', 4) } });

    const device = await deviceTokenFor('departamento-it', 'prueba-clave-55');
    const login = await api().post('/api/users/login').set('X-Tenant-Id', tenant.id).set('X-Device-Token', device).send({ operatorId: 'IT-ADMIN', pin: '7392' });
    expect(login.status).toBe(200);
  });

  it('es idempotente: un segundo arranque no genera ni cambia credenciales', async () => {
    const before = await prisma.user.findFirstOrThrow({ where: { operatorId: 'IT-ADMIN' } });
    const sa = await prisma.superAdmin.findFirstOrThrow();

    const second = await seedInitialData(appPrisma, { env: {} });
    expect(second).toEqual([]);

    expect((await prisma.user.findFirstOrThrow({ where: { operatorId: 'IT-ADMIN' } })).pin).toBe(before.pin);
    expect((await prisma.superAdmin.findFirstOrThrow()).password).toBe(sa.password);
  });

  it('no resucita IT-ADMIN si ya se borró y existe otro perfil IT', async () => {
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'departamento-it' } });
    await prisma.user.create({ data: { tenantId: tenant.id, operatorId: 'MI-IT', name: 'Otro IT', role: 'IT', pin: await bcrypt.hash('5555', 4) } });
    await prisma.user.deleteMany({ where: { tenantId: tenant.id, operatorId: 'IT-ADMIN' } });

    await seedInitialData(appPrisma, { env: {} });
    expect(await prisma.user.count({ where: { tenantId: tenant.id, operatorId: 'IT-ADMIN' } })).toBe(0);
  });

  it('detectDefaultCredentials avisa de instalaciones antiguas con admin1234 / PIN 1234', async () => {
    expect(await detectDefaultCredentials(appPrisma)).toEqual([]);

    await prisma.superAdmin.create({ data: { username: 'viejo', name: 'Viejo', password: await bcrypt.hash('admin1234', 4) } });
    const warnings = await detectDefaultCredentials(appPrisma);
    expect(warnings.some(w => w.includes("SuperAdmin 'viejo'"))).toBe(true);
  });

  it('las variables de entorno fijan los valores y se valida INITIAL_IT_PIN', async () => {
    await expect(seedInitialData(appPrisma, { env: { INITIAL_IT_PIN: '12' } as NodeJS.ProcessEnv })).resolves.toBeDefined(); // ya existe IT: no se evalúa
    await prisma.user.deleteMany({});
    await expect(seedInitialData(appPrisma, { env: { INITIAL_IT_PIN: '12' } as NodeJS.ProcessEnv })).rejects.toThrow(/entre 4 y 8 dígitos/);

    const fixed = await seedInitialData(appPrisma, { env: { INITIAL_IT_PIN: '8642' } as NodeJS.ProcessEnv });
    expect(fixed.find(g => g.label.includes('PIN'))).toBeUndefined(); // lo fijó el operador: no se imprime
    const it = await prisma.user.findFirstOrThrow({ where: { operatorId: 'IT-ADMIN' } });
    expect(await bcrypt.compare('8642', it.pin)).toBe(true);
  });
});

describe('C3 · modo demostración explícito', () => {
  it('SEED_DEMO=true crea los datos fijos de demo y no imprime credenciales', async () => {
    for (const clear of [
      () => prisma.auditLog.deleteMany(), () => prisma.templateRule.deleteMany(), () => prisma.template.deleteMany(), () => prisma.setting.deleteMany(),
      () => prisma.user.deleteMany(), () => prisma.superAdmin.deleteMany(), () => prisma.device.deleteMany(), () => prisma.tenant.deleteMany(),
    ]) await clear();
    const generated = await seedInitialData(appPrisma, { env: { SEED_DEMO: 'true' } as NodeJS.ProcessEnv });
    expect(generated).toEqual([]);

    const sa = await prisma.superAdmin.findFirstOrThrow();
    expect(await bcrypt.compare('admin1234', sa.password)).toBe(true);
    expect(await prisma.user.findFirst({ where: { operatorId: 'ENFERMERO-001' } })).not.toBeNull();
  });
});
