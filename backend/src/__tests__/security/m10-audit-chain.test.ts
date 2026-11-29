import { runAsTenant } from '../../lib/tenant-context';
import '../test-db';
import { removeTestDb } from '../test-db';
import type { Test } from 'supertest';
import { api, makeTenant, makeUser, prisma, sessionFor } from '../helpers';
import appPrisma from '../../lib/prisma';
import {
  GENESIS_HASH, appendAuditEntry, audit, computeAuditHash, verifyAuditChain, withAuditTransaction,
} from '../../services/audit.service';
import { sealLegacyAuditLogs } from '../../bootstrap/seal-audit-chain';

type AuditRow = { id: string; documentId: string | null; operatorId: string; eventType: string; timestamp: string };

/** Regresión de M10-lectura (consulta solo IT del propio departamento) y M10-integridad (cadena de hash). */
describe('M10 · lectura e integridad de la auditoría', () => {
  let a: Awaited<ReturnType<typeof makeTenant>>;
  let b: Awaited<ReturnType<typeof makeTenant>>;
  let itA: string; let nurseA: string; let itB: string;
  let docA: string; let docB: string;

  const as = (tenantId: string, token: string, req: Test) => req.set('X-Tenant-Id', tenantId).set('Authorization', `Bearer ${token}`);
  const chainOf = (tenantId: string) => prisma.auditLog.findMany({ where: { tenantId }, orderBy: { chainSeq: 'asc' } });
  const freshTenantWithChain = async (n: number) => {
    const { tenant } = await makeTenant();
    for (let i = 0; i < n; i++) {
      await audit({ tenantId: tenant.id, eventType: 'SETTING_CHANGED', operatorId: 'IT-X', description: `evento ${i}` });
    }
    return tenant.id;
  };

  beforeAll(async () => {
    a = await makeTenant();
    b = await makeTenant();
    await makeUser(a.tenant.id, 'IT', { operatorId: 'IT-A', pin: '1111' });
    await makeUser(a.tenant.id, 'nurse', { operatorId: 'ENF-A', pin: '2222' });
    await makeUser(b.tenant.id, 'IT', { operatorId: 'IT-B', pin: '3333' });
    itA = await sessionFor(a.tenant, a.password, 'IT-A', '1111');
    nurseA = await sessionFor(a.tenant, a.password, 'ENF-A', '2222');
    itB = await sessionFor(b.tenant, b.password, 'IT-B', '3333');
    const newDoc = (tenantId: string) => prisma.document.create({ data: { tenantId, originPc: 'PC', filename: 'f.pdf' } }).then(d => d.id);
    docA = await newDoc(a.tenant.id);
    docB = await newDoc(b.tenant.id);
    await audit({ tenantId: a.tenant.id, eventType: 'DOCUMENT_PRINTED', operatorId: 'ENF-A', documentId: docA, description: 'Documento enviado a imprimir.' });
    await audit({ tenantId: b.tenant.id, eventType: 'DOCUMENT_PRINTED', operatorId: 'ENF-B', documentId: docB, description: 'Secreto de B' });
  });
  afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

  describe('M10-lectura · control de acceso', () => {
    it.each(['/api/audit', '/api/audit/verify', '/api/audit/export.csv', '/api/audit/event-types'])('profesional no IT → 403 en %s', async (url) => {
      const res = await as(a.tenant.id, nurseA, api().get(url));
      expect(res.status).toBe(403);
    });

    it('sin token → 401', async () => {
      const res = await api().get('/api/audit').set('X-Tenant-Id', a.tenant.id);
      expect(res.status).toBe(401);
    });

    it('IT de otro departamento no puede consultar el registro ajeno', async () => {
      for (const url of ['/api/audit', '/api/audit/verify', '/api/audit/export.csv']) {
        const res = await as(a.tenant.id, itB, api().get(url));
        expect(res.status).toBe(403);
      }
    });

    it('IT de otro departamento solo ve sus propios registros', async () => {
      const res = await as(b.tenant.id, itB, api().get('/api/audit?pageSize=100'));
      expect(res.status).toBe(200);
      expect(res.body.items.length).toBeGreaterThan(0);
      expect(res.body.items.some((r: AuditRow) => r.documentId === docA || r.operatorId === 'IT-A' || r.operatorId === 'ENF-A')).toBe(false);
      const ids = res.body.items.map((r: AuditRow) => r.id);
      const own = await prisma.auditLog.count({ where: { id: { in: ids }, tenantId: b.tenant.id } });
      expect(own).toBe(ids.length);

      const csv = await as(b.tenant.id, itB, api().get('/api/audit/export.csv'));
      expect(csv.text).not.toContain(docA);
      expect(csv.text).toContain(docB);
    });
  });

  describe('M10-lectura · consulta', () => {
    it('lista paginada, orden por fecha descendente y solo columnas del log', async () => {
      for (let i = 0; i < 5; i++) {
        await audit({ tenantId: a.tenant.id, eventType: 'SETTING_CHANGED', operatorId: 'IT-A', description: `Ajuste modificado: k${i}` });
      }
      const res = await as(a.tenant.id, itA, api().get('/api/audit?pageSize=3&page=1'));
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body.pageSize).toBe(3);
      expect(res.body.items).toHaveLength(3);
      expect(res.body.total).toBeGreaterThanOrEqual(6);
      const times = res.body.items.map((r: AuditRow) => Date.parse(r.timestamp));
      expect([...times].sort((x, y) => y - x)).toEqual(times);
      expect(Object.keys(res.body.items[0]).sort()).toEqual(
        ['chainSeq', 'description', 'documentId', 'eventType', 'hash', 'id', 'operatorId', 'timestamp']);

      const page2 = await as(a.tenant.id, itA, api().get('/api/audit?pageSize=3&page=2'));
      const overlap = page2.body.items.filter((r: AuditRow) => res.body.items.some((x: AuditRow) => x.id === r.id));
      expect(overlap).toHaveLength(0);
    });

    it('pageSize por encima del máximo → 400', async () => {
      const res = await as(a.tenant.id, itA, api().get('/api/audit?pageSize=5000'));
      expect(res.status).toBe(400);
    });

    it('filtros: eventType, operatorId, documentId y fechas', async () => {
      const byType = await as(a.tenant.id, itA, api().get('/api/audit?eventType=DOCUMENT_PRINTED'));
      expect(byType.body.items.length).toBeGreaterThan(0);
      expect(byType.body.items.every((r: AuditRow) => r.eventType === 'DOCUMENT_PRINTED')).toBe(true);

      const byOp = await as(a.tenant.id, itA, api().get('/api/audit?operatorId=ENF-A&eventType='));
      expect(byOp.body.items.every((r: AuditRow) => r.operatorId === 'ENF-A')).toBe(true);

      const byDoc = await as(a.tenant.id, itA, api().get(`/api/audit?documentId=${docA}`));
      expect(byDoc.body.items).toHaveLength(1);

      const future = await as(a.tenant.id, itA, api().get('/api/audit?from=2999-01-01'));
      expect(future.body.total).toBe(0);
      const today = new Date().toISOString().slice(0, 10);
      const untilToday = await as(a.tenant.id, itA, api().get(`/api/audit?to=${today}`));
      expect(untilToday.body.total).toBeGreaterThan(0);

      expect((await as(a.tenant.id, itA, api().get('/api/audit?eventType=x;drop'))).status).toBe(400);
      expect((await as(a.tenant.id, itA, api().get('/api/audit?from=ayer'))).status).toBe(400);
    });

    it('exportación CSV: escapa fórmulas y queda auditada', async () => {
      await audit({ tenantId: a.tenant.id, eventType: 'LOGIN_FAILED', operatorId: '=HYPERLINK("http://x")', description: 'Login fallido: profesional inexistente.' });
      const res = await as(a.tenant.id, itA, api().get('/api/audit/export.csv'));
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/csv/);
      expect(res.headers['content-disposition']).toMatch(/attachment; filename="auditoria-/);
      expect(res.text.split('\r\n')[0]).toContain('timestamp,eventType,operatorId,documentId,description,chainSeq,hash,id');
      expect(res.text).toContain(`"'=HYPERLINK(""http://x"")"`);
      expect(res.text).not.toMatch(/(^|,)=HYPERLINK/m);

      const exported = await prisma.auditLog.findFirst({ where: { tenantId: a.tenant.id, eventType: 'AUDIT_EXPORTED' } });
      expect(exported?.operatorId).toBe('IT-A');
    });
  });

  describe('M10-integridad · cadena de hash', () => {
    it('cada registro enlaza con el anterior y su hash es reproducible', async () => {
      const rows = await chainOf(a.tenant.id);
      expect(rows.length).toBeGreaterThan(3);
      rows.forEach((row, i) => {
        expect(row.chainSeq).toBe(i + 1);
        expect(row.prevHash).toBe(i === 0 ? GENESIS_HASH : rows[i - 1].hash);
        expect(row.hash).toBe(computeAuditHash({ ...row, chainSeq: row.chainSeq!, prevHash: row.prevHash! }));
      });
      const res = await as(a.tenant.id, itA, api().get('/api/audit/verify'));
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.head.chainSeq).toBe(res.body.checked);
    });

    it('las cadenas son independientes por departamento', async () => {
      const [firstA] = await chainOf(a.tenant.id);
      const [firstB] = await chainOf(b.tenant.id);
      expect(firstA.prevHash).toBe(GENESIS_HASH);
      expect(firstB.prevHash).toBe(GENESIS_HASH);
      expect(firstB.chainSeq).toBe(1);
    });

    it('modificar un registro en la BD hace fallar verify (HASH_MISMATCH)', async () => {
      const tenantId = await freshTenantWithChain(5);
      const target = (await chainOf(tenantId))[2];
      await prisma.auditLog.update({ where: { id: target.id }, data: { description: 'manipulado' } });

      const result = await verifyAuditChain(tenantId);
      expect(result.ok).toBe(false);
      expect(result.firstBroken).toMatchObject({ id: target.id, chainSeq: 3, reason: 'HASH_MISMATCH' });
      expect(result.checked).toBe(2);
    });

    it('modificar el registro y recalcular su hash rompe el enlace del siguiente', async () => {
      const tenantId = await freshTenantWithChain(5);
      const rows = await chainOf(tenantId);
      const target = rows[1];
      const forged = { ...target, operatorId: 'OTRO', chainSeq: target.chainSeq!, prevHash: target.prevHash! };
      await prisma.auditLog.update({ where: { id: target.id }, data: { operatorId: 'OTRO', hash: computeAuditHash(forged) } });

      const result = await verifyAuditChain(tenantId);
      expect(result.firstBroken).toMatchObject({ id: rows[2].id, reason: 'PREV_HASH_MISMATCH' });
    });

    it('borrar un registro intermedio se detecta (SEQUENCE_GAP)', async () => {
      const tenantId = await freshTenantWithChain(4);
      const rows = await chainOf(tenantId);
      await prisma.auditLog.delete({ where: { id: rows[1].id } });
      const result = await verifyAuditChain(tenantId);
      expect(result.firstBroken).toMatchObject({ id: rows[2].id, reason: 'SEQUENCE_GAP' });
    });

    it('un registro insertado fuera del servicio se detecta (UNCHAINED_RECORD)', async () => {
      const tenantId = await freshTenantWithChain(2);
      const rogue = await prisma.auditLog.create({ data: { tenantId, eventType: 'LOGIN_OK', operatorId: 'X', description: 'insertado a mano' } });
      const result = await verifyAuditChain(tenantId);
      expect(result.firstBroken).toMatchObject({ id: rogue.id, reason: 'UNCHAINED_RECORD' });
    });

    it('el endpoint verify informa del primer registro roto', async () => {
      const { tenant, password } = await makeTenant();
      await makeUser(tenant.id, 'IT', { operatorId: 'IT-T', pin: '4444' });
      const token = await sessionFor(tenant, password, 'IT-T', '4444');   // LOGIN_OK = registro 1
      const first = (await chainOf(tenant.id))[0];
      await prisma.auditLog.update({ where: { id: first.id }, data: { timestamp: new Date('2020-01-01') } });

      const res = await as(tenant.id, token, api().get('/api/audit/verify'));
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(false);
      expect(res.body.firstBroken).toMatchObject({ id: first.id, chainSeq: 1, reason: 'HASH_MISMATCH' });
    });

    it('escrituras concurrentes mantienen la cadena', async () => {
      const { tenant } = await makeTenant();
      const N = 40;
      await Promise.all([
        ...Array.from({ length: N }, (_, i) =>
          audit({ tenantId: tenant.id, eventType: 'DOCUMENT_DOWNLOADED', operatorId: `OP-${i}`, description: `descarga ${i}` })),
        ...Array.from({ length: 10 }, (_, i) =>
          withAuditTransaction(tenant.id, tx => appendAuditEntry(tx, { tenantId: tenant.id, eventType: 'DOCUMENT_LOCKED', operatorId: `T-${i}`, description: `bloqueo ${i}` }))),
        audit({ tenantId: b.tenant.id, eventType: 'LOGIN_OK', operatorId: 'IT-B', description: 'otro departamento a la vez' }),
      ]);
      const rows = await chainOf(tenant.id);
      expect(rows).toHaveLength(N + 10);
      expect(rows.map(r => r.chainSeq)).toEqual(Array.from({ length: N + 10 }, (_, i) => i + 1));
      expect(await verifyAuditChain(tenant.id)).toMatchObject({ ok: true, checked: N + 10 });
      expect((await verifyAuditChain(b.tenant.id)).ok).toBe(true);
    });

    it('appendAuditEntry fuera de withAuditTransaction se rechaza', async () => {
      await expect(runAsTenant(a.tenant.id, () => appPrisma.$transaction(tx =>
        appendAuditEntry(tx, { tenantId: a.tenant.id, eventType: 'LOGIN_OK', operatorId: 'X', description: 'x' }))))
        .rejects.toThrow(/withAuditTransaction/);
    });
  });

  describe('M10-integridad · sellado de registros anteriores (ancla génesis)', () => {
    it('encadena los registros sin hash y añade AUDIT_CHAIN_SEALED; es idempotente', async () => {
      const { tenant } = await makeTenant();
      for (let i = 0; i < 3; i++) {
        await prisma.auditLog.create({ data: { tenantId: tenant.id, eventType: 'DOCUMENT_SIGNED', operatorId: 'ENF', description: `antiguo ${i}`, timestamp: new Date(2026, 0, 1 + i) } });
      }
      expect((await verifyAuditChain(tenant.id)).ok).toBe(false);

      const log = { log: jest.fn(), warn: jest.fn() };
      const first = await sealLegacyAuditLogs(appPrisma, log);
      expect(first.sealedRecords).toBeGreaterThanOrEqual(3);

      const rows = await chainOf(tenant.id);
      expect(rows.map(r => r.description.slice(0, 9))).toEqual(['antiguo 0', 'antiguo 1', 'antiguo 2', 'Sellado i']);
      expect(rows[3]).toMatchObject({ eventType: 'AUDIT_CHAIN_SEALED', operatorId: 'SYSTEM', chainSeq: 4 });
      expect(await verifyAuditChain(tenant.id)).toMatchObject({ ok: true, checked: 4 });

      const again = await sealLegacyAuditLogs(appPrisma, log);
      expect(again.sealedRecords).toBe(0);
      expect(await prisma.auditLog.count({ where: { tenantId: tenant.id } })).toBe(4);
    });

    it('no blanquea registros sin hash añadidos a un departamento que ya tiene cadena', async () => {
      const tenantId = await freshTenantWithChain(2);
      await prisma.auditLog.create({ data: { tenantId, eventType: 'LOGIN_OK', operatorId: 'X', description: 'insertado a mano' } });
      const log = { log: jest.fn(), warn: jest.fn() };
      await sealLegacyAuditLogs(appPrisma, log);
      expect(log.warn).toHaveBeenCalledWith(expect.stringContaining(tenantId));
      expect((await verifyAuditChain(tenantId)).firstBroken?.reason).toBe('UNCHAINED_RECORD');
    });
  });
});
