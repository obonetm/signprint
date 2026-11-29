import '../test-db';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, prisma, sessionFor } from '../helpers';
import { crc32 } from '../../utils/zip';

/** F3 · Derechos del interesado: búsqueda y exportación por NHC/DNI, solo IT, auditada sin el identificador. */
describe('F3 · derecho de acceso', () => {
  afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

  it('crc32 estándar', () => {
    expect(crc32(Buffer.from('123456789')).toString(16)).toBe('cbf43926');
  });

  it('el DNI se busca sin distinguir mayúsculas aunque se guardara en minúsculas (PostgreSQL, PD-02)', async () => {
    const t = await makeTenant();
    const itUser = await makeUser(t.tenant.id, 'IT');
    const itToken = await sessionFor(t.tenant, t.password, itUser.user.operatorId, itUser.pin);
    const byMeta = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'm.pdf', extractedMetadata: JSON.stringify({ DNI: '11223344b', NHC: '1' }) } });
    const bySlot = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 's.pdf', status: 'COMPLETED', signedAt: new Date() } });
    await prisma.signatureSlot.create({ data: { tenantId: t.tenant.id, documentId: bySlot.id, order: 1, role: 'PATIENT', status: 'SIGNED', fieldNumbers: '1', signerIdType: 'DNI', signerIdNumber: '11223344b' } });

    const res = await api().post('/api/data-subject/search').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${itToken}`).send({ dni: '11223344B' });
    expect(res.status).toBe(200);
    expect(res.body.documents.map((d: { id: string }) => d.id).sort()).toEqual([byMeta.id, bySlot.id].sort());
  });

  it('IT encuentra y exporta los documentos del paciente; otros roles no; la auditoría no guarda el NHC', async () => {
    const t = await makeTenant();
    const itUser = await makeUser(t.tenant.id, 'IT');
    const nurse = await makeUser(t.tenant.id, 'nurse');
    const itToken = await sessionFor(t.tenant, t.password, itUser.user.operatorId, itUser.pin);
    const nurseToken = await sessionFor(t.tenant, t.password, nurse.user.operatorId, nurse.pin);
    const meta = (nhc: string, dni: string) => JSON.stringify({ DNI: dni, APELLIDO1: 'García', APELLIDO2: '', NOMBRE: 'Ana', NHC: nhc });

    const mine = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'a.pdf', extractedMetadata: meta('445566', '12345678Z') } });
    await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'b.pdf', extractedMetadata: meta('4455667', '87654321X') } });
    const signedByDni = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'c.pdf', status: 'COMPLETED', signedAt: new Date() } });
    await prisma.signatureSlot.create({ data: { tenantId: t.tenant.id, documentId: signedByDni.id, order: 1, role: 'PATIENT', status: 'SIGNED', fieldNumbers: '1', signerName: 'Ana García', signerIdType: 'DNI', signerIdNumber: '12345678Z' } });

    const post = (path: string, token: string, body: object) => api().post(`/api/data-subject/${path}`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`).send(body);

    expect((await post('search', nurseToken, { nhc: '445566' })).status).toBe(403);
    expect((await post('search', itToken, {})).status).toBe(400);

    const byNhc = await post('search', itToken, { nhc: '445566' });
    expect(byNhc.status).toBe(200);
    expect(byNhc.body.documents.map((d: { id: string }) => d.id)).toEqual([mine.id]); // no coincide 4455667

    const byDni = await post('search', itToken, { dni: '12345678z' });
    expect(byDni.body.documents.map((d: { id: string }) => d.id).sort()).toEqual([mine.id, signedByDni.id].sort());
    expect(new Date(byDni.body.documents[0].retainUntil).getFullYear()).toBeGreaterThanOrEqual(new Date().getFullYear() + 5);

    const zip = await post('export', itToken, { dni: '12345678Z' }).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(zip.status).toBe(200);
    const body = zip.body as Buffer;
    expect(body.subarray(0, 4).toString('latin1')).toBe('PK\u0003\u0004');
    expect(body.includes(Buffer.from('resumen.json'))).toBe(true);
    expect(body.includes(Buffer.from('LEEME.txt'))).toBe(true);

    const logs = await prisma.auditLog.findMany({ where: { tenantId: t.tenant.id, eventType: 'DATA_SUBJECT_ACCESS' } });
    expect(logs.length).toBe(3);
    expect(JSON.stringify(logs)).not.toMatch(/445566|12345678Z/);
  });
});
