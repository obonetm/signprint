import '../test-db';
import { removeTestDb } from '../test-db';
import type { Server } from 'socket.io';
import { makeTenant, prisma } from '../helpers';
import { runAsTenant } from '../../lib/tenant-context';
import { toJson, toJsonOrNull } from '../../lib/json-column';
import { attachSocketAdapter, setRedisClientForTests } from '../../lib/redis';
import { appendAuditEntry, withAuditTransaction } from '../../services/audit.service';
import { findSubjectDocuments } from '../../services/data-subject.service';

/** Revisión de la PR de PD-02: cuatro fallos que no deben volver. */
describe('PD-02 · correcciones de la revisión', () => {
  afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

  it('auditoría: una transacción anidada del mismo departamento no se queda esperando el cerrojo de la externa', async () => {
    const t = await makeTenant();
    const outer = withAuditTransaction(t.tenant.id, async () => {
      await withAuditTransaction(t.tenant.id, async (tx) => {
        await appendAuditEntry(tx, { tenantId: t.tenant.id, eventType: 'SETTING_CHANGED', operatorId: 'SYSTEM', description: 'anidada' });
      });
    });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'bloqueada'>(resolve => { timer = setTimeout(() => resolve('bloqueada'), 8000); });
    const outcome = await Promise.race([outer.then(() => 'terminada' as const), timeout]);
    clearTimeout(timer);
    expect(outcome).toBe('terminada');
  }, 20000);

  it('arranque: con Redis inalcanzable attachSocketAdapter falla en el plazo con un mensaje claro (antes esperaba para siempre)', async () => {
    process.env.REDIS_URL = 'redis://127.0.0.1:1'; // puerto cerrado: node-redis reintenta sin fin
    setRedisClientForTests(null);
    try {
      const io = { adapter: jest.fn() } as unknown as Server;
      await expect(attachSocketAdapter(io, 400)).rejects.toThrow(/No se pudo conectar con Redis/);
      expect(io.adapter).not.toHaveBeenCalled();
    } finally {
      delete process.env.REDIS_URL;
    }
  }, 10000);

  it('derecho de acceso: NHC y DNI se buscan sin distinguir mayúsculas, también con mayúsculas y minúsculas mezcladas', async () => {
    const t = await makeTenant();
    const other = await makeTenant();
    const mixed = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'a.pdf', extractedMetadata: toJson('{"DNI":"aB12345x","NHC":"nhC-77"}') } });
    await prisma.document.create({ data: { tenantId: other.tenant.id, originPc: 'PC', filename: 'ajeno.pdf', extractedMetadata: toJson('{"DNI":"aB12345x"}') } });
    await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'otro.pdf', extractedMetadata: toJson('{"DNI":"aB12345y"}') } });

    const byDni = await runAsTenant(t.tenant.id, () => findSubjectDocuments(t.tenant.id, { dni: 'Ab12345X' }));
    expect(byDni.map(d => d.id)).toEqual([mixed.id]);        // ni el de otro departamento ni el DNI parecido
    const byNhc = await runAsTenant(t.tenant.id, () => findSubjectDocuments(t.tenant.id, { nhc: 'NHc-77' }));
    expect(byNhc.map(d => d.id)).toEqual([mixed.id]);
    expect(await runAsTenant(t.tenant.id, () => findSubjectDocuments(t.tenant.id, { nhc: 'nada' }))).toEqual([]);
  });

  it('jsonb: un NUL en los datos se quita en lugar de fallar con 500', async () => {
    expect(toJson('{"nombre":"A\\u0000na","lista":["x\\u0000"]}')).toEqual({ nombre: 'Ana', lista: ['x'] });
    expect(toJsonOrNull(null)).toBeDefined();
    const t = await makeTenant();
    const doc = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'nul.pdf', extractedMetadata: toJson('{"NOMBRE":"Mar\\u0000ia"}') } });
    expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).extractedMetadata).toEqual({ NOMBRE: 'Maria' });
  });
});
