import '../test-db';
import { removeTestDb } from '../test-db';
import { makeTenant, prisma } from '../helpers';
import { currentDbContext } from '../../lib/tenant-context';
import { forEachTenant } from '../../lib/tenant-jobs';
import { releaseStaleLocks } from '../../services/cron.service';
import { SocketService } from '../../services/socket.service';

/** T-02.3: el cron y los trabajadores procesan departamento a departamento, con el rol del departamento (RLS). */
describe('T-02.3 · trabajos por departamento', () => {
  let a: Awaited<ReturnType<typeof makeTenant>>;
  let b: Awaited<ReturnType<typeof makeTenant>>;
  const contexts: Array<{ tenantId: string; role: string; documentId: string }> = [];

  const stale = (tenantId: string) => prisma.document.create({
    data: { tenantId, originPc: 'PC-JOBS', filename: 'f.pdf', status: 'PROCESSING', lockedAt: new Date(Date.now() - 3 * 60 * 60 * 1000), lockedByTabletId: 'TABLET-0000000000', lockedByOperatorId: 'ENF' },
  });

  beforeAll(async () => {
    a = await makeTenant();
    b = await makeTenant();
    // La difusión por socket se hace dentro del trabajo de cada departamento: ahí se ve con qué contexto corre
    jest.spyOn(SocketService, 'emitDocument').mockImplementation((tenantId, _event, doc) => {
      const ctx = currentDbContext();
      contexts.push({ tenantId, role: ctx?.role ?? 'sin contexto', documentId: (doc as { id: string }).id });
    });
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    await prisma.$disconnect();
    removeTestDb();
  });

  it('releaseStaleLocks procesa cada departamento con el rol app_user y su propio tenantId (no app_superadmin)', async () => {
    const da = await stale(a.tenant.id);
    const db = await stale(b.tenant.id);

    expect(await releaseStaleLocks()).toBeGreaterThanOrEqual(2);

    const mine = contexts.filter(c => [da.id, db.id].includes(c.documentId));
    expect(mine).toHaveLength(2);
    expect(mine.find(c => c.documentId === da.id)).toMatchObject({ tenantId: a.tenant.id, role: 'app_user' });
    expect(mine.find(c => c.documentId === db.id)).toMatchObject({ tenantId: b.tenant.id, role: 'app_user' });
    expect((await prisma.document.findUniqueOrThrow({ where: { id: da.id } })).status).toBe('PENDING');
    expect((await prisma.document.findUniqueOrThrow({ where: { id: db.id } })).status).toBe('PENDING');
  });

  it('forEachTenant: cada función corre con el contexto de su departamento y un fallo no detiene a los demás', async () => {
    const seen: Array<{ id: string; ctxTenant: string | undefined; role: string | undefined }> = [];
    const results = await forEachTenant('test', async (tenant) => {
      const ctx = currentDbContext();
      seen.push({ id: tenant.id, ctxTenant: ctx?.tenantId, role: ctx?.role });
      if (tenant.id === a.tenant.id) throw new Error('falla solo el departamento A');
      return tenant.id;
    }, { id: { in: [a.tenant.id, b.tenant.id] } });

    expect(results).toEqual([b.tenant.id]);                       // A falló y no figura; B se procesó
    expect(seen).toHaveLength(2);
    for (const s of seen) expect(s).toMatchObject({ ctxTenant: s.id, role: 'app_user' });
  });
});
