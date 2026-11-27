import '../test-db';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, prisma, sessionFor } from '../helpers';

/** AUDITORIA, restos de la fase 7 (CFG-5): validación del inventario de puestos y de las palabras clave. */
describe('AUDITORÍA · validación de entrada (restos)', () => {
  let tenantId: string;
  let token: string;
  const auth = <T extends { set: (k: string, v: string) => T }>(r: T) => r.set('X-Tenant-Id', tenantId).set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    const t = await makeTenant();
    tenantId = t.tenant.id;
    const { user, pin } = await makeUser(tenantId, 'IT');
    token = await sessionFor(t.tenant, t.password, user.operatorId, pin);
  });
  afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

  it('mapeo de puesto: tipos y longitudes comprobados (antes llegaba a la BD lo que fuera)', async () => {
    const post = (body: object) => auth(api().post('/api/devices/mappings')).send(body);
    expect((await post({ originPc: { $gt: '' }, kioskGroup: 'Planta 3' })).status).toBe(400);
    expect((await post({ originPc: 'PC-1', kioskGroup: 'x'.repeat(101) })).status).toBe(400);
    expect((await post({ originPc: 'PC-1', kioskGroup: 'Planta 3', printerName: 42 })).status).toBe(400);
    expect((await post({ originPc: 'PC-1', kioskGroup: 'Planta 3', printerName: 'HP-01' })).status).toBe(200);
  });

  it('palabras clave de plantilla: texto, como máximo 50 y de 100 caracteres (antes un no-texto daba 500)', async () => {
    const create = (keywords: unknown) => auth(api().post('/api/templates')).send({ name: 'T', schemaJson: '[]', keywords });
    expect((await create(['a', 'b'])).status).toBe(400);
    expect((await create(Array.from({ length: 51 }, (_, i) => `k${i}`).join(','))).status).toBe(400);
    expect((await create('x'.repeat(101))).status).toBe(400);
    expect((await create('consentimiento, anestesia')).status).toBe(201);
  });
});
