import '../test-db';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, prisma, sessionFor } from '../helpers';
import { runAsSystem, runAsTenant } from '../../lib/tenant-context';
import appPrisma, { MissingDbContextError } from '../../lib/prisma';
import { DEFAULT_TENANT_SLUG } from '../../constants';
import type { Test } from 'supertest';

/** Regresión de C4 / PoC P7a–P7d: un IT solo administra SU departamento. */
describe('C4 · aislamiento entre departamentos', () => {
  let a: Awaited<ReturnType<typeof makeTenant>>;        // departamento "cliente" A
  let b: Awaited<ReturnType<typeof makeTenant>>;        // departamento víctima B
  let root: Awaited<ReturnType<typeof makeTenant>>;     // departamento por defecto (IT global)
  let itA: string; let itRoot: string; let nurseB: Awaited<ReturnType<typeof makeUser>>;
  let saToken: string;

  beforeAll(async () => {
    a = await makeTenant();
    b = await makeTenant();
    root = await makeTenant({ slug: DEFAULT_TENANT_SLUG });
    await makeUser(a.tenant.id, 'IT', { operatorId: 'A-IT', pin: '1111' });
    await makeUser(a.tenant.id, 'nurse', { operatorId: 'A-ENF', pin: '3333' });
    await makeUser(b.tenant.id, 'IT', { operatorId: 'B-IT', pin: '9999' });
    nurseB = await makeUser(b.tenant.id, 'nurse', { operatorId: 'B-ENF', pin: '4821' });
    await makeUser(root.tenant.id, 'IT', { operatorId: 'ROOT-IT', pin: '2222' });
    itA = await sessionFor(a.tenant, a.password, 'A-IT', '1111');
    itRoot = await sessionFor(root.tenant, root.password, 'ROOT-IT', '2222');

    const sa = await prisma.superAdmin.create({ data: { username: 'sa', name: 'Root', password: await bcrypt.hash('x', 4) } });
    saToken = jwt.sign({ userId: sa.id, role: 'SUPERADMIN', name: 'Root' }, process.env.SUPERADMIN_JWT_SECRET!, {
      issuer: 'clinicsign-auth', audience: 'clinicsign-tablet', expiresIn: '1h',
    });
  });

  afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

  const asA = (req: Test) => req.set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${itA}`);

  describe('usuarios (PoC P7a: toma de cuenta por PUT /api/users/:id)', () => {
    it('un IT no puede cambiar el PIN de un usuario de otro departamento', async () => {
      const res = await asA(api().put(`/api/users/${nurseB.user.id}`)).send({ pin: '0000' });
      expect(res.status).toBe(404);

      const row = await prisma.user.findUniqueOrThrow({ where: { id: nurseB.user.id } });
      expect(await bcrypt.compare('4821', row.pin)).toBe(true);       // el PIN original sigue vigente
      expect(await bcrypt.compare('0000', row.pin)).toBe(false);
    });

    it('un IT no puede borrar usuarios de otro departamento', async () => {
      const res = await asA(api().delete(`/api/users/${nurseB.user.id}`));
      expect(res.status).toBe(404);
      expect(await prisma.user.count({ where: { id: nurseB.user.id } })).toBe(1);
    });

    it('sí puede gestionar los de su propio departamento y no moverlos a otro', async () => {
      const target = await makeUser(a.tenant.id, 'nurse', { operatorId: 'A-ENF-2' });
      const res = await asA(api().put(`/api/users/${target.user.id}`)).send({ name: 'Nuevo nombre', tenantId: b.tenant.id });
      expect(res.status).toBe(200);
      expect(res.body.name).toBe('Nuevo nombre');
      expect(res.body).not.toHaveProperty('pin');
      expect((await prisma.user.findUniqueOrThrow({ where: { id: target.user.id } })).tenantId).toBe(a.tenant.id);
    });

    it('ADR-0018: un perfil IT antiguo (desactivado) no se puede editar ni reactivar desde la administración', async () => {
      const legacy = await prisma.user.create({ data: { tenantId: a.tenant.id, operatorId: 'A-IT-VIEJO', name: 'IT', role: 'IT', isActive: false, pin: await bcrypt.hash('1234', 4) } });
      const res = await asA(api().put(`/api/users/${legacy.id}`)).send({ name: 'reactivado', pin: '5678' });
      expect(res.status).toBe(404);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: legacy.id } })).isActive).toBe(false);
    });
  });

  describe('gestión global (PoC P7b–P7d)', () => {
    const globalCalls: Array<[string, (r: ReturnType<typeof api>) => Test]> = [
      ['GET /api/tenants', r => r.get('/api/tenants')],
      ['POST /api/tenants', r => r.post('/api/tenants').send({ name: 'Tmp', slug: 'tmp-c', password: 'x12345678' })],
      ['PUT /api/tenants/:id (renombrar B)', r => r.put(`/api/tenants/${b.tenant.id}`).send({ name: 'Hospital B (modificado por A)' })],
      ['DELETE /api/tenants/:id (borrar B)', r => r.delete(`/api/tenants/${b.tenant.id}`)],
      ['GET /api/global-users', r => r.get('/api/global-users')],
      ['PUT /api/global-users/:id', r => r.put(`/api/global-users/${nurseB.user.id}`).send({ pin: '0000' })],
      ['DELETE /api/global-users/:id', r => r.delete(`/api/global-users/${nurseB.user.id}`)],
    ];

    // ADR-0018: los «IT» de las pruebas son SuperAdmin (administran todo); el caso a comprobar es un profesional
    it.each(globalCalls)('un profesional de un departamento cualquiera recibe 403 en %s', async (_name, call) => {
      const nurse = await sessionFor(a.tenant, a.password, 'A-ENF', '3333');
      const res = await call(api()).set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${nurse}`);
      expect(res.status).toBe(403);
    });

    it('B no ha sido modificado ni borrado tras los intentos', async () => {
      const t = await prisma.tenant.findUniqueOrThrow({ where: { id: b.tenant.id } });
      expect(t.name).not.toContain('modificado');
      expect(await prisma.user.count({ where: { tenantId: b.tenant.id } })).toBe(1); // ADR-0018: solo el profesional (el «IT» es SuperAdmin)
      expect(await prisma.tenant.count({ where: { slug: 'tmp-c' } })).toBe(0);
    });

    it('el IT del departamento por defecto sí puede listar departamentos y usuarios globales', async () => {
      const t = await api().get('/api/tenants').set('Authorization', `Bearer ${itRoot}`);
      expect(t.status).toBe(200);
      const u = await api().get('/api/global-users').set('Authorization', `Bearer ${itRoot}`);
      expect(u.status).toBe(200);
      expect(JSON.stringify(u.body)).not.toMatch(/\$2[aby]\$/);
    });

    it('un SuperAdmin también', async () => {
      const t = await api().get('/api/tenants').set('Authorization', `Bearer ${saToken}`);
      expect(t.status).toBe(200);
    });

    it('un SuperAdmin borrado deja de tener acceso aunque su token no haya caducado', async () => {
      await prisma.superAdmin.deleteMany({ where: { username: 'sa' } });
      const t = await api().get('/api/tenants').set('Authorization', `Bearer ${saToken}`);
      expect(t.status).toBe(401);
    });

    it('un profesional que no es IT recibe 403 en la gestión global', async () => {
      const nurse = await sessionFor(a.tenant, a.password, 'A-ENF', '3333');
      const res = await api().get('/api/tenants').set('Authorization', `Bearer ${nurse}`);
      expect(res.status).toBe(403);
    });
  });

  describe('red de seguridad de Prisma (tenant-filter) y RLS de PostgreSQL (ADR-0011)', () => {
    it('dentro del contexto de A, un id de B se comporta como inexistente en findUnique/update/delete', async () => {
      await runAsTenant(a.tenant.id, async () => {
        expect(await appPrisma.user.findUnique({ where: { id: nurseB.user.id } })).toBeNull();
        await expect(appPrisma.user.update({ where: { id: nurseB.user.id }, data: { name: 'hack' } })).rejects.toThrow();
        await expect(appPrisma.user.delete({ where: { id: nurseB.user.id } })).rejects.toThrow();
      });
      const row = await prisma.user.findUniqueOrThrow({ where: { id: nurseB.user.id } });
      expect(row.name).not.toBe('hack');
    });

    it('RLS: aunque la consulta pida el tenantId de B (tenant-filter lo respeta), PostgreSQL no devuelve ni escribe nada', async () => {
      await runAsTenant(a.tenant.id, async () => {
        expect(await appPrisma.user.findMany({ where: { tenantId: b.tenant.id } })).toEqual([]);
        expect(await appPrisma.user.count({ where: { tenantId: b.tenant.id } })).toBe(0);
        expect((await appPrisma.user.updateMany({ where: { tenantId: b.tenant.id }, data: { name: 'hack' } })).count).toBe(0);
        await expect(appPrisma.setting.create({ data: { tenantId: b.tenant.id, key: 'intruso', value: 'x' } })).rejects.toThrow(/row-level security/);
      });
      expect(await prisma.setting.findUnique({ where: { tenantId_key: { tenantId: b.tenant.id, key: 'intruso' } } })).toBeNull();
    });

    it('con el contexto de su propio departamento las operaciones funcionan', async () => {
      await runAsTenant(b.tenant.id, async () => {
        const updated = await appPrisma.user.update({ where: { id: nurseB.user.id }, data: { name: 'B ENF renombrado' } });
        expect(updated.name).toBe('B ENF renombrado');
      });
    });

    it('sin contexto la consulta se rechaza (antes no se restringía)', async () => {
      await expect(appPrisma.user.findUnique({ where: { id: nurseB.user.id } })).rejects.toBeInstanceOf(MissingDbContextError);
    });

    it('en una operación global (app_superadmin) se ven todos los departamentos', async () => {
      const ids = await runAsSystem('test', () => appPrisma.tenant.findMany({ select: { id: true } }));
      expect(ids.map(t => t.id)).toEqual(expect.arrayContaining([a.tenant.id, b.tenant.id]));
    });
  });
});
