import '../test-db';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import { removeTestDb } from '../test-db';
import { api, jsonOf, jsonRead, makeTenant, makeUser, prisma, sessionFor, MINIMAL_PDF } from '../helpers';

/**
 * Plantillas globales: SuperAdmin publica una copia de la plantilla de un departamento y el IT de otro la importa
 * como copia propia (PDF base incluido). Retirar la global no toca las copias importadas.
 */
const UPLOADS = path.join(process.cwd(), 'uploads');
const SCHEMA = [{ name: 'firma_paciente', type: 'signature', signerRole: 'patient' }];

describe('Plantillas globales', () => {
  const cleanup: string[] = [];
  let saToken: string;
  let source: { tenantId: string; templateId: string };
  let target: { tenantId: string; itToken: string; doctorToken: string };

  const asSa = <T extends { set: (k: string, v: string) => T }>(r: T) => r.set('Authorization', `Bearer ${saToken}`);
  const asTarget = <T extends { set: (k: string, v: string) => T }>(r: T, token = target.itToken) =>
    r.set('X-Tenant-Id', target.tenantId).set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    const sa = await prisma.superAdmin.create({ data: { username: `sa-gt-${Date.now()}`, name: 'SA GT', password: await bcrypt.hash('clave-del-superadmin', 4) } });
    saToken = (await api().post('/api/superadmin/login').send({ username: sa.username, password: 'clave-del-superadmin' })).body.token;

    const a = await makeTenant();
    const pdfRel = path.join(a.tenant.id, 'templates', 'template-origen.pdf');
    fs.mkdirSync(path.join(UPLOADS, path.dirname(pdfRel)), { recursive: true });
    fs.writeFileSync(path.join(UPLOADS, pdfRel), MINIMAL_PDF);
    const tpl = await prisma.template.create({
      data: { tenantId: a.tenant.id, name: 'Consentimiento quirúrgico', schemaJson: jsonOf(SCHEMA), basePdfPath: pdfRel, filenamePattern: '{fecha}-consentimiento' },
    });
    source = { tenantId: a.tenant.id, templateId: tpl.id };

    const b = await makeTenant();
    const it = await makeUser(b.tenant.id, 'IT');
    const doctor = await makeUser(b.tenant.id, 'doctor');
    target = {
      tenantId: b.tenant.id,
      itToken: await sessionFor(b.tenant, b.password, it.user.operatorId, it.pin),
      doctorToken: await sessionFor(b.tenant, b.password, doctor.user.operatorId, doctor.pin),
    };
    cleanup.push(path.join(UPLOADS, a.tenant.id), path.join(UPLOADS, b.tenant.id));
  });

  afterAll(async () => {
    for (const p of cleanup) fs.rmSync(p, { recursive: true, force: true });
    await prisma.$disconnect();
    removeTestDb();
  });

  it('SuperAdmin ve las plantillas de un departamento y publica una como global con copia de su PDF', async () => {
    const own = await asSa(api().get(`/api/superadmin/tenants/${source.tenantId}/templates`));
    expect(own.status).toBe(200);
    expect(own.body).toEqual([expect.objectContaining({ id: source.templateId, name: 'Consentimiento quirúrgico', hasPdf: true })]);
    expect(own.body[0].basePdfPath).toBeUndefined();

    const res = await asSa(api().post('/api/superadmin/templates')).send(source);
    expect(res.status).toBe(201);
    expect(res.body).toEqual(expect.objectContaining({ name: 'Consentimiento quirúrgico', hasPdf: true }));

    const row = await prisma.globalTemplate.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(jsonRead(row.schemaJson)).toEqual(SCHEMA);
    expect(row.basePdfPath).toMatch(/^_global[\\/]templates[\\/]/);
    cleanup.push(path.join(UPLOADS, row.basePdfPath!));
    expect(fs.readFileSync(path.join(UPLOADS, row.basePdfPath!))).toEqual(MINIMAL_PDF);

    const list = await asSa(api().get('/api/superadmin/templates'));
    expect(list.body.map((t: { id: string }) => t.id)).toContain(res.body.id);
  });

  it('el IT de otro departamento la importa como plantilla propia, con su propio PDF', async () => {
    const published = await prisma.globalTemplate.findFirstOrThrow({ where: { name: 'Consentimiento quirúrgico' } });
    const list = await asTarget(api().get('/api/templates/global'));
    expect(list.status).toBe(200);
    expect(list.body.map((t: { id: string }) => t.id)).toContain(published.id);

    const res = await asTarget(api().post('/api/templates/import-global')).send({ globalTemplateId: published.id });
    expect(res.status).toBe(201);
    const copy = await prisma.template.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(copy.tenantId).toBe(target.tenantId);
    expect(copy.filenamePattern).toBe('{fecha}-consentimiento');
    expect(jsonRead(copy.schemaJson)).toEqual(SCHEMA);
    expect(copy.basePdfPath!.startsWith(path.join(target.tenantId, 'templates'))).toBe(true);
    expect(fs.readFileSync(path.join(UPLOADS, copy.basePdfPath!))).toEqual(MINIMAL_PDF);
  });

  it('solo la administración importa y solo el SuperAdmin publica; un profesional, ninguna de las dos', async () => {
    const published = await prisma.globalTemplate.findFirstOrThrow({ where: { name: 'Consentimiento quirúrgico' } });
    expect((await asTarget(api().post('/api/templates/import-global'), target.doctorToken).send({ globalTemplateId: published.id })).status).toBe(403);
    expect((await asTarget(api().get('/api/templates/global'), target.doctorToken)).status).toBe(403);
    expect((await asTarget(api().post('/api/superadmin/templates'), target.doctorToken).send(source)).status).toBe(401);
    expect((await api().get('/api/superadmin/templates')).status).toBe(401);
  });

  it('rechaza identificadores no válidos y plantillas de otro departamento', async () => {
    expect((await asSa(api().post('/api/superadmin/templates')).send({ tenantId: 'x', templateId: source.templateId })).status).toBe(400);
    expect((await asSa(api().post('/api/superadmin/templates')).send({ tenantId: target.tenantId, templateId: source.templateId })).status).toBe(404);
    expect((await asTarget(api().post('/api/templates/import-global')).send({ globalTemplateId: 'no-uuid' })).status).toBe(400);
    expect((await asTarget(api().post('/api/templates/import-global')).send({ globalTemplateId: '00000000-0000-4000-8000-000000000000' })).status).toBe(404);
  });

  it('retirar la global borra su PDF pero no las copias importadas', async () => {
    const published = await prisma.globalTemplate.findFirstOrThrow({ where: { name: 'Consentimiento quirúrgico' } });
    const res = await asSa(api().delete(`/api/superadmin/templates/${published.id}`));
    expect(res.status).toBe(204);
    expect(await prisma.globalTemplate.findUnique({ where: { id: published.id } })).toBeNull();
    expect(fs.existsSync(path.join(UPLOADS, published.basePdfPath!))).toBe(false);
    expect(await prisma.template.count({ where: { tenantId: target.tenantId, name: 'Consentimiento quirúrgico' } })).toBe(1);
    expect((await asSa(api().delete(`/api/superadmin/templates/${published.id}`))).status).toBe(404);
  });
});
