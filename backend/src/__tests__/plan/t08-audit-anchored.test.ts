import '../test-db';
import { removeTestDb } from '../test-db';
import { api, asDbSuperuser, makeTenant, makeUser, prisma, sessionFor } from '../helpers';
import appPrisma from '../../lib/prisma';
import { runAsTenant } from '../../lib/tenant-context';
import { audit, GENESIS_HASH } from '../../services/audit.service';
import {
  anchorAllTenants, computeAnchorHash, createAnchorForTenant, merkleRootOfHashes, merkleTreeHash, stampPendingAnchors,
} from '../../services/audit-anchor.service';
import { formatSyslog } from '../../services/siem.service';

const engineFetch = jest.fn();
jest.mock('../../lib/engine-client', () => ({
  ...jest.requireActual('../../lib/engine-client'),
  engineFetch: (...args: unknown[]) => engineFetch(...args),
}));

/**
 * ADR-0020 (PD-08): auditoría solo de inserción, anclas Merkle selladas por la TSA, copia de las anclas al SIEM y
 * exportación verificable. El verificador externo tiene sus propios tests (tools/audit-verify).
 */

afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

const chainOf = (tenantId: string) => prisma.auditLog.findMany({ where: { tenantId }, orderBy: { chainSeq: 'asc' } });
const withEvents = async (n: number) => {
  const { tenant } = await makeTenant();
  for (let i = 0; i < n; i++) await audit({ tenantId: tenant.id, eventType: 'SETTING_CHANGED', operatorId: 'X', description: `evento ${i}` });
  return tenant.id;
};
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body }) as unknown as Response;

describe('T-08.1 · auditoría solo de inserción', () => {
  it('la aplicación no puede modificar ni borrar la auditoría (permisos de PostgreSQL)', async () => {
    const tenantId = await withEvents(1);
    const [row] = await chainOf(tenantId);
    await runAsTenant(tenantId, async () => {
      await expect(appPrisma.auditLog.update({ where: { id: row.id }, data: { description: 'x' } })).rejects.toThrow();
      await expect(appPrisma.auditLog.delete({ where: { id: row.id } })).rejects.toThrow();
    });
  });

  it('el trigger lo impide también al dueño de la base de datos', async () => {
    const tenantId = await withEvents(1);
    const [row] = await chainOf(tenantId);
    await expect(prisma.auditLog.update({ where: { id: row.id }, data: { description: 'x' } })).rejects.toThrow(/solo de inserción/);
    await expect(prisma.$executeRawUnsafe(`DELETE FROM "AuditLog" WHERE id = '${row.id}'`)).rejects.toThrow(/solo de inserción/);
    expect((await prisma.auditLog.findUniqueOrThrow({ where: { id: row.id } })).description).toBe('evento 0');
  });
});

describe('T-08.2 · anclas Merkle', () => {
  it('Merkle RFC 6962: vectores de Certificate Transparency', () => {
    const leaves = ['', '00', '10', '2021', '3031', '40414243', '5051525354555657', '606162636465666768696a6b6c6d6e6f'].map(h => Buffer.from(h, 'hex'));
    expect(merkleTreeHash(leaves.slice(0, 1)).toString('hex')).toBe('6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d');
    expect(merkleTreeHash(leaves.slice(0, 3)).toString('hex')).toBe('aeb6bcfe274b70a14fb067a5e5578264db0fa9b51af5e0ba159158f329e06e77');
    expect(merkleTreeHash(leaves).toString('hex')).toBe('5dc9da79a70659a9ad559cb701ded9a2ab9d823aad2f4960cfe370eff4604328');
  });

  it('hash del ancla: mismo vector que tools/audit-verify', () => {
    expect(computeAnchorHash({
      tenantId: '22222222-2222-4222-8222-222222222222', fromSeq: 1, toSeq: 1, merkleRoot: 'a'.repeat(64),
      prevAnchorHash: GENESIS_HASH, createdAt: new Date('2026-11-30T11:45:00.000Z'),
    })).toBe('d245f1f4c3f0f68c043f8a26ac0f000d2121567a34fcfaa644de5f39717a2b48');
  });

  it('ancla los eventos nuevos, se encadena con la anterior y lo anota en la auditoría', async () => {
    const tenantId = await withEvents(3);
    const first = await createAnchorForTenant(tenantId);
    expect(first).toMatchObject({ fromSeq: 1, toSeq: 3, eventCount: 3, prevAnchorHash: GENESIS_HASH, timestampStatus: 'PENDING' });
    const rows = await chainOf(tenantId);
    expect(first!.merkleRoot).toBe(merkleRootOfHashes(rows.slice(0, 3).map(r => r.hash!)));
    const sealed = rows[rows.length - 1];
    expect(sealed.eventType).toBe('AUDIT_CHAIN_SEALED');
    expect(sealed.description).toContain(first!.anchorHash);

    await audit({ tenantId, eventType: 'SETTING_CHANGED', operatorId: 'X', description: 'otro' });
    const second = await createAnchorForTenant(tenantId);
    // El tramo nuevo incluye el AUDIT_CHAIN_SEALED de la primera y el evento nuevo
    expect(second).toMatchObject({ fromSeq: 4, toSeq: 5, prevAnchorHash: first!.anchorHash });
  });

  it('sin actividad desde la última ancla no crea otra (aunque haya quedado su propio AUDIT_CHAIN_SEALED)', async () => {
    const tenantId = await withEvents(2);
    expect(await createAnchorForTenant(tenantId)).not.toBeNull();
    expect(await createAnchorForTenant(tenantId)).toBeNull();
    expect(await prisma.auditAnchor.count({ where: { tenantId } })).toBe(1);
  });

  it('con un hueco en la cadena (evento borrado saltándose la BD) no ancla', async () => {
    const tenantId = await withEvents(3);
    const rows = await chainOf(tenantId);
    await asDbSuperuser(tx => tx.auditLog.delete({ where: { id: rows[1].id } }));
    expect(await createAnchorForTenant(tenantId)).toBeNull();
  });

  it('un ancla no se modifica ni se borra; solo se completa su sello de tiempo', async () => {
    const tenantId = await withEvents(1);
    const anchor = (await createAnchorForTenant(tenantId))!;
    await expect(prisma.auditAnchor.update({ where: { id: anchor.id }, data: { merkleRoot: 'f'.repeat(64) } })).rejects.toThrow(/sello de tiempo/);
    await expect(prisma.auditAnchor.delete({ where: { id: anchor.id } })).rejects.toThrow(/no se borran/);
    await prisma.auditAnchor.update({ where: { id: anchor.id }, data: { timestampStatus: 'STAMPED', timestampToken: 'dG9rZW4=' } });
    await expect(prisma.auditAnchor.update({ where: { id: anchor.id }, data: { timestampToken: 'b3Rybw==' } })).rejects.toThrow(/sello de tiempo/);
  });

  it('una pasada por todos los departamentos ancla los que tienen actividad', async () => {
    const tenantId = await withEvents(2);
    const result = await anchorAllTenants();
    expect(result.failed).toBe(0);
    expect(await prisma.auditAnchor.count({ where: { tenantId } })).toBe(1);
  });
});

describe('T-08.3 · sello de tiempo de las anclas y copia al SIEM', () => {
  beforeEach(() => engineFetch.mockReset());

  it('sella el anchorHash con la TSA del motor; TSA caída → pendiente y reintento; sin TSA → NO_TSA', async () => {
    // Las anclas de los tests anteriores siguen pendientes y la pasada empieza por la más antigua: se sellan antes,
    // para que la pasada empiece por el ancla de este test
    engineFetch.mockResolvedValue(json(200, { token: 'dG9rZW4=', genTime: '2026-11-30T12:00:00+00:00' }));
    await stampPendingAnchors();
    const tenantId = await withEvents(1);
    const anchor = (await createAnchorForTenant(tenantId))!;
    const statusOf = async () => (await prisma.auditAnchor.findUniqueOrThrow({ where: { id: anchor.id } }));

    engineFetch.mockResolvedValue(json(503, { detail: { code: 'TSA_UNAVAILABLE' } }));
    await stampPendingAnchors();
    expect(await statusOf()).toMatchObject({ timestampStatus: 'PENDING', timestampAttempts: 1 });

    engineFetch.mockResolvedValue(json(409, { detail: { code: 'TSA_DISABLED' } }));
    await stampPendingAnchors();
    expect((await statusOf()).timestampStatus).toBe('NO_TSA');

    engineFetch.mockResolvedValue(json(200, { token: 'dG9rZW4=', genTime: '2026-11-30T12:00:00+00:00' }));
    await stampPendingAnchors();
    expect(await statusOf()).toMatchObject({ timestampStatus: 'STAMPED', timestampToken: 'dG9rZW4=' });
    const [path, req] = engineFetch.mock.calls[engineFetch.mock.calls.length - 1] as [string, { body: string }];
    expect(path).toBe('/api/pdf/timestamp');
    expect(JSON.parse(req.body).sha256).toBe(anchor.anchorHash);
  });

  it('la línea del SIEM del ancla lleva siempre su descripción (rango, raíz y hash); el resto, solo si se pide', () => {
    const base = { id: 'i', tenantId: 't', operatorId: 'SYSTEM_CRON', documentId: null, timestamp: new Date(), chainSeq: 9, hash: 'h' };
    const anchorLine = formatSyslog({ ...base, eventType: 'AUDIT_CHAIN_SEALED', description: `Ancla … ancla ${'c'.repeat(64)}.` }, { includeDescription: false, appName: 'clinicsign' });
    expect(anchorLine).toContain(`ancla ${'c'.repeat(64)}`);
    const other = formatSyslog({ ...base, eventType: 'LOGIN_OK', description: 'Ana Pérez' }, { includeDescription: false, appName: 'clinicsign' });
    expect(other).not.toContain('Ana Pérez');
  });
});

describe('T-08.4 · exportación verificable', () => {
  it('el SuperAdmin descarga la cadena completa (con prevHash) y las anclas; queda auditado; un profesional no', async () => {
    const { tenant, password } = await makeTenant();
    await makeUser(tenant.id, 'IT', { operatorId: 'sa-t08', pin: 'Clave-T08-12345' });
    const nurse = await makeUser(tenant.id, 'nurse');
    const sa = await sessionFor(tenant, password, 'sa-t08', 'Clave-T08-12345');
    for (let i = 0; i < 3; i++) await audit({ tenantId: tenant.id, eventType: 'SETTING_CHANGED', operatorId: 'X', description: `e${i}` });
    await createAnchorForTenant(tenant.id);

    const res = await api().get('/api/audit/export.json').set('X-Tenant-Id', tenant.id).set('Authorization', `Bearer ${sa}`);
    expect(res.status).toBe(200);
    expect(res.body.manifest).toMatchObject({ format: 'clinicsign-audit-export', version: 1, tenantId: tenant.id, anchorCount: 1 });
    expect(res.body.manifest.eventCount).toBe(res.body.events.length);
    expect(res.body.events[0]).toMatchObject({ chainSeq: 1, prevHash: GENESIS_HASH });
    expect(res.body.anchors[0]).toMatchObject({ fromSeq: 1, toSeq: 3 });
    expect(await prisma.auditLog.count({ where: { tenantId: tenant.id, eventType: 'AUDIT_EXPORTED' } })).toBe(1);

    const nurseToken = await sessionFor(tenant, password, nurse.user.operatorId, nurse.pin);
    expect((await api().get('/api/audit/export.json').set('X-Tenant-Id', tenant.id).set('Authorization', `Bearer ${nurseToken}`)).status).toBe(403);
  });
});
