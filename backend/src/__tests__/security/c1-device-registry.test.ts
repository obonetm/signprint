import '../test-db';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, prisma, sessionFor } from '../helpers';
import { describeTablet } from '../../services/device-registry.service';

/** C1 · Inventario: alta automática de tablets, identidad conservada, bloqueo de una tablet perdida. */
describe('C1 · inventario de dispositivos', () => {
  afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

  it('la tablet conserva su identidad, IT la nombra y bloquearla invalida su token al momento', async () => {
    const t = await makeTenant();
    const it = await makeUser(t.tenant.id, 'IT');
    const itToken = await sessionFor(t.tenant, t.password, it.user.operatorId, it.pin);

    const first = await api().post('/api/tenants/login').send({ slug: t.tenant.slug, password: t.password });
    const tid = first.body.tabletId as string;
    expect(tid).toMatch(/^TABLET-[0-9A-F]{10}$/);
    const again = await api().post('/api/tenants/login').send({ slug: t.tenant.slug, password: t.password, deviceId: tid });
    expect(again.body.tabletId).toBe(tid);
    // Un id inventado o de otro formato no se acepta: se emite uno nuevo
    const forged = await api().post('/api/tenants/login').send({ slug: t.tenant.slug, password: t.password, deviceId: 'TABLET-0000000000' });
    expect(forged.body.tabletId).not.toBe('TABLET-0000000000');

    const auth = (r: ReturnType<ReturnType<typeof api>['get']>) => r.set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${itToken}`);
    const list = await auth(api().get('/api/devices/inventory'));
    expect(list.body.map((d: { id: string }) => d.id)).toContain(tid);

    await auth(api().patch(`/api/devices/inventory/${tid}`)).send({ label: 'Tablet 3', manufacturer: 'Samsung', model: 'SM-X200', serialNumber: 'R5ABC' });
    expect(await describeTablet(t.tenant.id, tid)).toBe(`Tablet 3 (Samsung SM-X200, nº serie R5ABC) · ${tid}`);

    const users = () => api().get('/api/users').set('X-Tenant-Id', t.tenant.id).set('X-Device-Token', again.body.deviceToken);
    expect((await users()).status).toBe(200);
    await auth(api().patch(`/api/devices/inventory/${tid}`)).send({ status: 'BLOCKED' });
    const blocked = await users();
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('DEVICE_BLOCKED');
    expect((await api().post('/api/tenants/login').send({ slug: t.tenant.slug, password: t.password, deviceId: tid })).body.code).toBe('DEVICE_BLOCKED');

    const audit = await prisma.auditLog.findFirst({ where: { tenantId: t.tenant.id, description: { contains: 'ACTIVE → BLOCKED' } } });
    expect(audit).not.toBeNull();
  });

  it('pads y puestos: alta manual y emparejamiento solo pad → puesto del mismo departamento', async () => {
    const t = await makeTenant();
    const it = await makeUser(t.tenant.id, 'IT');
    const token = await sessionFor(t.tenant, t.password, it.user.operatorId, it.pin);
    const call = (m: 'post' | 'patch', path: string, body: object) => api()[m](`/api/devices/inventory${path}`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`).send(body);
    expect((await call('post', '', { kind: 'TABLET' })).status).toBe(400);
    const pad = (await call('post', '', { kind: 'PAD', manufacturer: 'Wacom', model: 'STU-540' })).body;
    const station = (await call('post', '', { kind: 'STATION', label: 'Admisión 1' })).body;
    expect((await call('patch', `/${station.id}`, { pairedWithId: pad.id })).status).toBe(400);
    const paired = await call('patch', `/${pad.id}`, { pairedWithId: station.id });
    expect(paired.body.pairedWithId).toBe(station.id);
  });
});
