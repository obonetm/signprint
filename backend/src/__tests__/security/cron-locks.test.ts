import '../test-db';
import fs from 'fs';
import path from 'path';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, prisma, sessionFor, deviceTokenOf } from '../helpers';
import appPrisma from '../../lib/prisma';
import { expirePendingDocuments, releaseStaleLocks } from '../../services/cron.service';
import { lockTimeoutMs } from '../../constants';
import { SocketService } from '../../services/socket.service';
import type { Test } from 'supertest';

/** Regresión: el cron recoge los MARKING_FOR_DELETION huérfanos y libera los bloqueos PROCESSING abandonados. */
describe('cron robusto', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let nurse: string;
  const HOUR = 60 * 60 * 1000;
  const emitted: Array<{ event: string; payload: unknown }> = [];

  const doc = (data: Record<string, unknown> = {}) =>
    prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC-L5', filename: 'f.pdf', pdfFilePath: null, ...data } });
  const get = (id: string) => prisma.document.findUniqueOrThrow({ where: { id } });
  const asNurse = (r: Test) => r.set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`);

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'L5-ENF', pin: '1212' });
    nurse = await sessionFor(t.tenant, t.password, 'L5-ENF', '1212');
    jest.spyOn(SocketService, 'emitToTenant').mockImplementation((_tenant, event, payload) => { emitted.push({ event, payload }); });
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
    await prisma.$disconnect();
    removeTestDb();
  });
  beforeEach(async () => {
    emitted.length = 0;
    await prisma.document.updateMany({ where: { tenantId: t.tenant.id }, data: { status: 'COMPLETED' } });
  });

  describe('caducidad y huérfanos MARKING_FOR_DELETION', () => {
    it('un MARKING_FOR_DELETION huérfano (aunque sea reciente) se cierra como EXPIRED y borra su PDF', async () => {
      const rel = path.join(t.tenant.id, 'pending', 'huerfano.pdf');
      const abs = path.join(process.cwd(), 'uploads', rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, 'pdf');
      const orphan = await doc({ status: 'MARKING_FOR_DELETION', pdfFilePath: rel });

      // Ningún PENDING caducado en esta pasada: antes el cron salía sin mirar los huérfanos
      expect(await expirePendingDocuments()).toBe(1);

      const row = await get(orphan.id);
      expect(row.status).toBe('EXPIRED');
      expect(row.pdfFilePath).toBeNull();
      expect(fs.existsSync(abs)).toBe(false);
      expect(await prisma.auditLog.count({ where: { documentId: orphan.id, eventType: 'DOCUMENT_EXPIRED' } })).toBe(1);
      expect(emitted).toEqual([{ event: 'document:updated', payload: { id: orphan.id, status: 'EXPIRED', deviceGroup: null } }]);
    });

    it('los PENDING de más de 12 h caducan; los recientes no', async () => {
      const old = await doc({ createdAt: new Date(Date.now() - 13 * HOUR) });
      const recent = await doc();
      expect(await expirePendingDocuments()).toBe(1);
      expect((await get(old.id)).status).toBe('EXPIRED');
      expect((await get(recent.id)).status).toBe('PENDING');
    });

    it('una segunda pasada no vuelve a procesar ni a auditar', async () => {
      const old = await doc({ createdAt: new Date(Date.now() - 13 * HOUR) });
      await expirePendingDocuments();
      const events = async () => (await prisma.auditLog.findMany({ where: { documentId: old.id }, orderBy: { chainSeq: 'asc' } })).map(l => l.eventType);
      // T-00.6: la caducidad audita sus dos transiciones (marcar y cerrar); antes la primera no se auditaba
      expect(await events()).toEqual(['DOCUMENT_EXPIRING', 'DOCUMENT_EXPIRED']);
      expect(await expirePendingDocuments()).toBe(0);
      expect(await events()).toEqual(['DOCUMENT_EXPIRING', 'DOCUMENT_EXPIRED']);
    });
  });

  describe('bloqueos PROCESSING abandonados (lockedAt)', () => {
    it('reclamar fija lockedAt; liberar lo borra', async () => {
      const d = await doc();
      const before = Date.now();
      expect((await asNurse(api().post(`/api/documents/${d.id}/claim`)).set('X-Device-Token', deviceTokenOf(nurse)).send({ tabletId: 'TAB-1' })).status).toBe(200);
      const locked = await get(d.id);
      expect(locked.lockedAt).not.toBeNull();
      expect(locked.lockedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);

      expect((await asNurse(api().delete(`/api/documents/${d.id}/claim`))).status).toBe(200);
      expect((await get(d.id)).lockedAt).toBeNull();
    });

    it('cancelar un documento bloqueado limpia también el bloqueo', async () => {
      const { user } = await makeUser(t.tenant.id, 'IT', { operatorId: `L5-IT-${Date.now()}`, pin: '3434' });
      const itToken = await sessionFor(t.tenant, t.password, user.operatorId, '3434');
      const d = await doc({ status: 'PROCESSING', lockedAt: new Date(), lockedByTabletId: 'TAB', lockedByOperatorId: 'L5-ENF' });
      expect((await api().delete(`/api/documents/${d.id}`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${itToken}`)).status).toBe(200);
      const row = await get(d.id);
      expect(row.status).toBe('CANCELLED');
      expect(row.lockedAt).toBeNull();
      expect(row.lockedByOperatorId).toBeNull();
    });

    it('un bloqueo más antiguo que el umbral vuelve a PENDING con auditoría y aviso por socket; uno reciente no se toca', async () => {
      const timeout = 30 * 60 * 1000;
      const stale = await doc({ status: 'PROCESSING', lockedAt: new Date(Date.now() - timeout - 60_000), lockedByTabletId: 'TAB-X', lockedByOperatorId: 'OP-X', version: 4, deviceGroup: 'Consulta_1' });
      const fresh = await doc({ status: 'PROCESSING', lockedAt: new Date(Date.now() - 60_000), lockedByTabletId: 'TAB-Y', lockedByOperatorId: 'OP-Y' });

      expect(await releaseStaleLocks(new Date(), timeout)).toBe(1);

      const row = await get(stale.id);
      expect(row).toMatchObject({ status: 'PENDING', lockedAt: null, lockedByTabletId: null, lockedByOperatorId: null, version: 5 });
      expect((await get(fresh.id)).status).toBe('PROCESSING');

      const logs = await prisma.auditLog.findMany({ where: { documentId: stale.id } });
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({ eventType: 'DOCUMENT_UNLOCKED', operatorId: 'SYSTEM_CRON' });
      expect(emitted).toEqual([{ event: 'document:updated', payload: { id: stale.id, status: 'PENDING', deviceGroup: 'Consulta_1' } }]);
    });

    it('los PROCESSING sin lockedAt (anteriores a la migración) se consideran abandonados', async () => {
      const legacy = await doc({ status: 'PROCESSING', lockedByOperatorId: 'OP-OLD' });
      expect(await releaseStaleLocks()).toBe(1);
      expect((await get(legacy.id)).status).toBe('PENDING');
    });

    it('si el documento cambia entre la consulta y la liberación (OCC), no se libera', async () => {
      const d = await doc({ status: 'PROCESSING', lockedAt: new Date(0), lockedByOperatorId: 'OP' });
      const realTx = appPrisma.$transaction.bind(appPrisma);
      const spy = jest.spyOn(appPrisma, '$transaction').mockImplementationOnce(async (fn: Parameters<typeof appPrisma.$transaction>[0]) => {
        // Otra petición lo firma justo antes de que el cron actúe
        await prisma.document.update({ where: { id: d.id }, data: { status: 'COMPLETED', version: { increment: 1 } } });
        return realTx(fn);
      });
      expect(await releaseStaleLocks()).toBe(0);
      spy.mockRestore();
      expect((await get(d.id)).status).toBe('COMPLETED');
    });

    it('el umbral es configurable con LOCK_TIMEOUT_MINUTES (por defecto 30 min)', () => {
      const prev = process.env.LOCK_TIMEOUT_MINUTES;
      try {
        delete process.env.LOCK_TIMEOUT_MINUTES;
        expect(lockTimeoutMs()).toBe(30 * 60 * 1000);
        process.env.LOCK_TIMEOUT_MINUTES = '5';
        expect(lockTimeoutMs()).toBe(5 * 60 * 1000);
        process.env.LOCK_TIMEOUT_MINUTES = 'basura';
        expect(lockTimeoutMs()).toBe(30 * 60 * 1000);
      } finally {
        if (prev === undefined) delete process.env.LOCK_TIMEOUT_MINUTES; else process.env.LOCK_TIMEOUT_MINUTES = prev;
      }
    });
  });
});
