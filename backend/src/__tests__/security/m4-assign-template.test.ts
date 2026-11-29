import '../test-db';
import { toJson } from '../../lib/json-column';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, prisma, sessionFor } from '../helpers';

/** Regresión de M4 / PoC P9: solo se asignan plantillas del propio departamento. */
describe('M4 · assignTemplate valida la plantilla', () => {
  let a: Awaited<ReturnType<typeof makeTenant>>;
  let b: Awaited<ReturnType<typeof makeTenant>>;
  let nurseA: string;
  let templateA: { id: string }; let templateB: { id: string };
  const SECRET_SCHEMA = '{"campos":[{"nombre":"SECRETO-DE-B"}]}';

  const newDoc = () => prisma.document.create({ data: { tenantId: a.tenant.id, originPc: 'PC', filename: 'f.pdf', pdfFilePath: 'x.pdf' } });
  const assign = (docId: string, templateId: unknown) =>
    api().patch(`/api/documents/${docId}/template`).set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${nurseA}`).send({ templateId });

  beforeAll(async () => {
    a = await makeTenant(); b = await makeTenant();
    await makeUser(a.tenant.id, 'nurse', { operatorId: 'A-ENF', pin: '1111' });
    nurseA = await sessionFor(a.tenant, a.password, 'A-ENF', '1111');
    templateA = await prisma.template.create({ data: { tenantId: a.tenant.id, name: 'Plantilla A', schemaJson: {} } });
    templateB = await prisma.template.create({ data: { tenantId: b.tenant.id, name: 'Plantilla B', schemaJson: toJson(SECRET_SCHEMA) } });
  });
  afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

  it('P9: la plantilla de otro departamento → 404, sin enlazarla ni filtrar su schemaJson', async () => {
    const doc = await newDoc();
    const res = await assign(doc.id, templateB.id);

    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain('SECRETO-DE-B');
    expect(JSON.stringify(res.body)).not.toContain('Plantilla B');

    const row = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
    expect(row.templateId).toBeNull();
    expect(row.version).toBe(1);
    expect(await prisma.auditLog.count({ where: { documentId: doc.id } })).toBe(0);
  });

  it('plantilla inexistente → 404 (no un error de clave foránea)', async () => {
    const doc = await newDoc();
    const res = await assign(doc.id, '00000000-0000-0000-0000-000000000000');
    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/plantilla no encontrada/i);
    expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).templateId).toBeNull();
  });

  it('templateId ausente o no textual → 400', async () => {
    const doc = await newDoc();
    expect((await assign(doc.id, undefined)).status).toBe(400);
    expect((await assign(doc.id, { not: 'string' })).status).toBe(400);
  });

  it('plantilla propia: se asigna y la auditoría registra el operador del token (no USER_FALLBACK)', async () => {
    const doc = await newDoc();
    const res = await assign(doc.id, templateA.id);
    expect(res.status).toBe(200);
    expect(res.body.templateId).toBe(templateA.id);

    const logs = await prisma.auditLog.findMany({ where: { documentId: doc.id, eventType: 'TEMPLATE_ASSIGNED' } });
    expect(logs).toHaveLength(1);
    expect(logs[0].operatorId).toBe('A-ENF');
    expect(await prisma.auditLog.count({ where: { operatorId: 'USER_FALLBACK' } })).toBe(0);
  });
});
