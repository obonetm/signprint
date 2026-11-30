import '../test-db';
import fs from 'fs';
import path from 'path';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor, deviceTokenOf } from '../helpers';
import { SocketService, toDocumentEvent } from '../../services/socket.service';
import type { Test } from 'supertest';

/**
 * Regresiones: la tablet emparejada solo ve los documentos de su grupo, y los eventos de socket van con
 * payload mínimo (id, estado y grupo; nunca datos del paciente).
 */
describe('filtro por grupo de quiosco y payloads mínimos de socket', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let nurse: string;
  let itToken: string;
  const emitted: Array<{ tenantId: string; event: string; payload: object }> = [];
  const MINIMAL_KEYS = ['deviceGroup', 'id', 'status'];

  const as = (token: string, r: Test) => r.set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`);
  const doc = (data: Record<string, unknown> = {}) =>
    prisma.document.create({
      data: { tenantId: t.tenant.id, originPc: 'PC-1', filename: 'GARCIA_LOPEZ_Maria_consentimiento.pdf', extractedMetadata: { paciente: 'María García' }, ...data },
    });
  const lastEmit = () => emitted[emitted.length - 1];
  const expectMinimal = (payload: object) => {
    expect(Object.keys(payload).sort()).toEqual(MINIMAL_KEYS);
    expect(JSON.stringify(payload)).not.toMatch(/GARCIA|María|consentimiento|\.pdf/i);
  };

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'L4-ENF', pin: '5656' });
    await makeUser(t.tenant.id, 'IT', { operatorId: 'L4-IT', pin: '7878' });
    nurse = await sessionFor(t.tenant, t.password, 'L4-ENF', '5656');
    itToken = await sessionFor(t.tenant, t.password, 'L4-IT', '7878');
    jest.spyOn(SocketService, 'emitToTenant').mockImplementation((tenantId, event, payload) => { emitted.push({ tenantId, event, payload: payload as object }); });
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
    await prisma.$disconnect();
    removeTestDb();
  });
  beforeEach(() => { emitted.length = 0; });

  describe('GET /api/documents?deviceGroup', () => {
    it('con grupo devuelve solo los documentos de ese grupo; sin grupo, todos', async () => {
      const g1 = await doc({ deviceGroup: 'Consulta_1' });
      const g2 = await doc({ deviceGroup: 'Consulta_2' });
      const none = await doc();

      const res = await as(nurse, api().get('/api/documents').query({ status: 'PENDING', deviceGroup: 'Consulta_1' }));
      expect(res.status).toBe(200);
      const ids = res.body.map((d: { id: string }) => d.id);
      expect(ids).toContain(g1.id);
      expect(ids).not.toContain(g2.id);
      expect(ids).not.toContain(none.id);

      const all = (await as(nurse, api().get('/api/documents').query({ status: 'PENDING' }))).body.map((d: { id: string }) => d.id);
      expect(all).toEqual(expect.arrayContaining([g1.id, g2.id, none.id]));
    });

    it('un grupo repetido o desmesurado → 400', async () => {
      expect((await as(nurse, api().get('/api/documents?deviceGroup=a&deviceGroup=b'))).status).toBe(400);
      expect((await as(nurse, api().get('/api/documents').query({ deviceGroup: 'x'.repeat(101) }))).status).toBe(400);
    });

    it('la subida asigna el grupo según el mapeo del PC de origen y lo emite en document:new sin datos del paciente', async () => {
      await prisma.deviceMapping.create({ data: { tenantId: t.tenant.id, originPc: 'PC-CONSULTA-1', kioskGroup: 'Consulta_1' } });
      const res = await as(nurse, api().post('/api/documents/upload'))
        .field('filename', 'GARCIA_LOPEZ_Maria_consentimiento.pdf').field('originPc', 'PC-CONSULTA-1')
        .attach('pdf', MINIMAL_PDF, { filename: 'a.pdf', contentType: 'application/pdf' });
      expect(res.status).toBe(201);
      expect(res.body.document.deviceGroup).toBe('Consulta_1');

      const ev = emitted.find(e => e.event === 'document:new')!;
      expect(ev.tenantId).toBe(t.tenant.id);
      expect(ev.payload).toEqual({ id: res.body.document.id, status: 'PENDING', deviceGroup: 'Consulta_1' });
      expectMinimal(ev.payload);
    });
  });

  describe('payloads de los eventos de documento', () => {
    it('document:locked y la liberación (document:updated) llevan solo id, estado y grupo', async () => {
      const d = await doc({ deviceGroup: 'Consulta_2' });
      expect((await as(nurse, api().post(`/api/documents/${d.id}/claim`)).set('X-Device-Token', deviceTokenOf(nurse)).send({ tabletId: 'TAB-1' })).status).toBe(200);
      expect(lastEmit()).toMatchObject({ event: 'document:locked', payload: { id: d.id, status: 'PROCESSING', deviceGroup: 'Consulta_2' } });
      expectMinimal(lastEmit().payload);

      expect((await as(nurse, api().delete(`/api/documents/${d.id}/claim`))).status).toBe(200);
      expect(lastEmit()).toEqual({ tenantId: t.tenant.id, event: 'document:updated', payload: { id: d.id, status: 'PENDING', deviceGroup: 'Consulta_2' } });
    });

    it('la cancelación emite document:updated CANCELLED con su grupo', async () => {
      const d = await doc({ deviceGroup: 'Consulta_1' });
      expect((await as(itToken, api().delete(`/api/documents/${d.id}`))).status).toBe(200);
      expect(lastEmit()).toEqual({ tenantId: t.tenant.id, event: 'document:updated', payload: { id: d.id, status: 'CANCELLED', deviceGroup: 'Consulta_1' } });
    });

    it('la asignación de plantilla emite el payload mínimo (sin plantilla ni metadatos)', async () => {
      const tpl = await prisma.template.create({ data: { tenantId: t.tenant.id, name: 'Consentimiento', schemaJson: {} } });
      const d = await doc();
      expect((await as(nurse, api().patch(`/api/documents/${d.id}/template`)).send({ templateId: tpl.id })).status).toBe(200);
      expect(lastEmit()).toEqual({ tenantId: t.tenant.id, event: 'document:updated', payload: { id: d.id, status: 'PENDING', deviceGroup: null } });
    });

    it('toDocumentEvent descarta todo lo que no sea id, estado y grupo (document:completed incluido)', () => {
      const full = { id: 'd1', status: 'COMPLETED', deviceGroup: 'G', filename: 'X.pdf', signedPdfPath: 't/signed/X.pdf', extractedMetadata: '{}' };
      expect(toDocumentEvent(full)).toEqual({ id: 'd1', status: 'COMPLETED', deviceGroup: 'G' });
      expect(toDocumentEvent({ id: 'd2', status: 'PENDING' })).toEqual({ id: 'd2', status: 'PENDING', deviceGroup: null });
    });
  });
});
