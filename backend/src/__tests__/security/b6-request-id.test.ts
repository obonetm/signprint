import '../test-db';
import { removeTestDb } from '../test-db';
import { api, deviceTokenFor, makeTenant, prisma } from '../helpers';
import { logger } from '../../lib/logger';
import { requestContext } from '../../lib/request-context';

/** B6: el requestId sigue disponible para el logger después de los middlewares (JSON, tenant, auth). */
describe('B6 · requestId en una petición real', () => {
  afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

  it('lo que se registra durante la petición lleva la referencia de su cabecera X-Request-Id', async () => {
    const t = await makeTenant();
    const device = await deviceTokenFor(t.tenant.slug, t.password);
    const seen: Array<string | undefined> = [];
    const spy = jest.spyOn(logger, 'info').mockImplementation(() => { seen.push(requestContext.getStore()?.requestId); });
    const res = await api().post('/api/telemetry').set('X-Tenant-Id', t.tenant.id).set('X-Device-Token', device)
      .send([{ level: 'INFO', context: 'Test', message: 'hola' }]);
    spy.mockRestore();
    expect(res.status).toBe(200);
    expect(seen).toEqual([res.headers['x-request-id']]);
  });
});
