import '../test-db';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { removeTestDb } from '../test-db';
import { DEFAULT_TENANT_SLUG } from '../../constants';
import { api, deviceTokenFor, deviceTokenOf, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';

/**
 * ADR-0018: el SuperAdmin administra los departamentos (no hay perfiles IT), todos los profesionales firman (rol único con
 * categoría) y hay varias cuentas SuperAdmin, todas iguales.
 */

let t: Awaited<ReturnType<typeof makeTenant>>;
let admin: string;

const saLogin = (username: string, password: string) => api().post('/api/superadmin/login').send({ username, password });

beforeAll(async () => {
  // auditGlobal escribe en el departamento por defecto
  if (!(await prisma.tenant.findUnique({ where: { slug: DEFAULT_TENANT_SLUG } }))) await makeTenant({ slug: DEFAULT_TENANT_SLUG });
  t = await makeTenant();
  await makeUser(t.tenant.id, 'IT', { operatorId: 'sa-ana', pin: 'Clave-Ana-12345' });
  admin = await sessionFor(t.tenant, t.password, 'sa-ana', 'Clave-Ana-12345');
});
afterAll(async () => {
  fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
  await prisma.$disconnect();
  removeTestDb();
});

const asAdmin = <T extends { set: (k: string, v: string) => T }>(r: T) => r.set('Authorization', `Bearer ${admin}`);

describe('ADR-0018 · profesionales', () => {
  it('el alta exige una categoría válida y crea siempre el rol de firma', async () => {
    const bad = await asAdmin(api().post('/api/users')).set('X-Tenant-Id', t.tenant.id).send({ operatorId: 'ADM-1', name: 'A', pin: '4821' });
    expect(bad.status).toBe(400);
    const wrong = await asAdmin(api().post('/api/users')).set('X-Tenant-Id', t.tenant.id).send({ operatorId: 'ADM-1', name: 'A', category: 'IT', pin: '4821' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.code).toBe('INVALID_CATEGORY');

    const ok = await asAdmin(api().post('/api/users')).set('X-Tenant-Id', t.tenant.id).send({ operatorId: 'ADM-1', name: 'A', category: 'administrative', pin: '4821' });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ role: 'professional', category: 'administrative' });
  });

  it('un administrativo también reclama un documento para firmarlo', async () => {
    const { user, pin } = await makeUser(t.tenant.id, 'administrative');
    const session = await sessionFor(t.tenant, t.password, user.operatorId, pin);
    const rel = `${t.tenant.id}/pending/adr18-${crypto.randomBytes(4).toString('hex')}.pdf`;
    fs.mkdirSync(path.join(process.cwd(), 'uploads', path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(process.cwd(), 'uploads', rel), MINIMAL_PDF);
    const doc = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'f.pdf', pdfFilePath: rel } });
    const claim = await api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id)
      .set('Authorization', `Bearer ${session}`).set('X-Device-Token', deviceTokenOf(session)).send({});
    expect(claim.status).toBe(200);
  });

  it('un perfil IT antiguo no entra, y su sesión anterior deja de valer', async () => {
    const legacy = await prisma.user.create({ data: { tenantId: t.tenant.id, operatorId: 'IT-VIEJO', name: 'IT', role: 'IT', category: 'nurse', pin: await bcrypt.hash('4821', 4) } });
    const device = await deviceTokenFor(t.tenant.slug, t.password);
    const login = await api().post('/api/users/login').set('X-Tenant-Id', t.tenant.id).set('X-Device-Token', device).send({ operatorId: 'IT-VIEJO', pin: '4821' });
    expect(login.status).toBe(401);
    expect((await prisma.auditLog.findFirst({ where: { operatorId: legacy.operatorId, eventType: 'LOGIN_FAILED' } }))).not.toBeNull();
  });
});

describe('ADR-0018 · el SuperAdmin administra un departamento', () => {
  it('con su sesión y el departamento de la petición; una cabecera de suplantación de otro departamento se rechaza', async () => {
    const ok = await asAdmin(api().get('/api/audit')).set('X-Tenant-Id', t.tenant.id);
    expect(ok.status).toBe(200);
    const other = await makeTenant();
    const mismatch = await asAdmin(api().get('/api/audit')).set('X-Tenant-Id', t.tenant.id).set('X-Impersonate-Tenant-Id', other.tenant.id);
    expect(mismatch.status).toBe(403);
    // Cada acceso queda auditado a su nombre
    expect(await prisma.auditLog.count({ where: { tenantId: t.tenant.id, eventType: 'IMPERSONATION', operatorId: 'SUPERADMIN:sa-ana' } })).toBeGreaterThan(0);
  });

  it('no puede firmar: las acciones de profesional siguen siendo de profesionales', async () => {
    const res = await asAdmin(api().get('/api/documents/offline-key')).set('X-Tenant-Id', t.tenant.id);
    expect(res.status).toBe(403);
  });
});

describe('ADR-0018 · cuentas SuperAdmin', () => {
  it('cualquier SuperAdmin crea otra cuenta, que debe cambiar la contraseña al entrar', async () => {
    const created = await asAdmin(api().post('/api/superadmin/admins')).send({ username: 'sa-luis', name: 'Luis Gómez', password: 'Inicial-Luis-123' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ username: 'sa-luis', isActive: true, mustChangeSecret: true });
    expect(JSON.stringify(created.body)).not.toContain('Inicial-Luis-123');

    const list = await asAdmin(api().get('/api/superadmin/admins'));
    expect(list.status).toBe(200);
    expect(list.body.find((a: { username: string }) => a.username === 'sa-ana').isSelf).toBe(true);
    expect(list.body.find((a: { username: string }) => a.username === 'sa-luis').isSelf).toBe(false);

    const dup = await asAdmin(api().post('/api/superadmin/admins')).send({ username: 'sa-luis', name: 'Otro', password: 'Inicial-Otro-1234' });
    expect(dup.status).toBe(409);
    const weak = await asAdmin(api().post('/api/superadmin/admins')).send({ username: 'sa-x', name: 'X', password: 'corta' });
    expect(weak.status).toBe(400);
  });

  it('nadie modifica su propia cuenta desde aquí', async () => {
    const me = await prisma.superAdmin.findUniqueOrThrow({ where: { username: 'sa-ana' } });
    const res = await asAdmin(api().patch(`/api/superadmin/admins/${me.id}`)).send({ isActive: false });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SUPERADMIN_SELF');
  });

  it('desactivar otra cuenta le impide entrar y corta la sesión que tuviera abierta; se puede reactivar', async () => {
    const luis = await prisma.superAdmin.findUniqueOrThrow({ where: { username: 'sa-luis' } });
    await prisma.superAdmin.update({ where: { id: luis.id }, data: { mustChangeSecret: false } });
    const luisToken = (await saLogin('sa-luis', 'Inicial-Luis-123')).body.token as string;
    expect((await api().get('/api/superadmin/tenants').set('Authorization', `Bearer ${luisToken}`)).status).toBe(200);

    expect((await asAdmin(api().patch(`/api/superadmin/admins/${luis.id}`)).send({ isActive: false })).status).toBe(200);
    expect((await api().get('/api/superadmin/tenants').set('Authorization', `Bearer ${luisToken}`)).status).toBe(401);
    expect((await saLogin('sa-luis', 'Inicial-Luis-123')).status).toBe(401);

    expect((await asAdmin(api().patch(`/api/superadmin/admins/${luis.id}`)).send({ isActive: true })).status).toBe(200);
    expect((await saLogin('sa-luis', 'Inicial-Luis-123')).status).toBe(200);
    const entries = await prisma.auditLog.findMany({ where: { operatorId: 'SUPERADMIN:sa-ana', description: { contains: 'sa-luis' } } });
    expect(entries.length).toBeGreaterThanOrEqual(3);
  });

  it('restablecer la contraseña de otra cuenta obliga a cambiarla y no deja la contraseña en la auditoría', async () => {
    const luis = await prisma.superAdmin.findUniqueOrThrow({ where: { username: 'sa-luis' } });
    const res = await asAdmin(api().patch(`/api/superadmin/admins/${luis.id}`)).send({ password: 'Nueva-Luis-98765' });
    expect(res.status).toBe(200);
    expect(res.body.mustChangeSecret).toBe(true);
    const audit = await prisma.auditLog.findMany({ where: { description: { contains: 'sa-luis' } } });
    for (const e of audit) expect(e.description).not.toContain('Nueva-Luis-98765');
  });
});
