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
      data: {
        tenantId: a.tenant.id,
        name: 'Consentimiento quirúrgico',
        schemaJson: jsonOf(SCHEMA),
        basePdfPath: pdfRel,
        filenamePattern: '{fecha}-consentimiento',
        requireFullRead: true,
        expirationHours: 48,
        rules: { create: [{ keyword: 'Consentimiento-Qx' }] },
      },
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
    const copy = await prisma.template.findUniqueOrThrow({ where: { id: res.body.id }, include: { rules: true } });
    expect(copy.tenantId).toBe(target.tenantId);
    expect(copy.filenamePattern).toBe('{fecha}-consentimiento');
    expect(copy.requireFullRead).toBe(true);
    expect(copy.expirationHours).toBe(48);
    expect(copy.rules.map(r => r.keyword)).toEqual(['Consentimiento-Qx']);
    expect(jsonRead(copy.schemaJson)).toEqual(SCHEMA);
    expect(copy.basePdfPath!.startsWith(path.join(target.tenantId, 'templates'))).toBe(true);
    expect(fs.readFileSync(path.join(UPLOADS, copy.basePdfPath!))).toEqual(MINIMAL_PDF);
  });

  it('SuperAdmin crea y edita una plantilla global directamente con todas sus opciones y PDF base', async () => {
    const elements = JSON.stringify([
      { id: 'f1', type: 'firma', x: 50, y: 50, width: 180, height: 60, page: 1, signerRole: 'PATIENT', minEvidenceLevel: 'N2' },
      { id: 'c1', type: 'checkbox', x: 50, y: 140, width: 24, height: 24, page: 1, label: 'Acepto', required: true, filledBy: 'PATIENT' },
    ]);
    const created = await asSa(api().post('/api/superadmin/templates'))
      .field('name', 'Consentimiento Global Directo')
      .field('keywords', 'global_kw1, global_kw2')
      .field('filenamePattern', '[NHC] - [NOMBRE]')
      .field('requireFullRead', 'true')
      .field('expirationHours', '72')
      .field('schemaJson', elements)
      .attach('pdf', MINIMAL_PDF, { filename: 'base.pdf', contentType: 'application/pdf' });
    expect(created.status).toBe(201);
    expect(created.body).toEqual(expect.objectContaining({
      name: 'Consentimiento Global Directo',
      hasPdf: true,
      requireFullRead: true,
      expirationHours: 72,
      keywords: ['global_kw1', 'global_kw2'],
      version: 1,
    }));

    const stored = await prisma.globalTemplate.findUniqueOrThrow({ where: { id: created.body.id } });
    const firstPdf = path.join(UPLOADS, stored.basePdfPath!);
    cleanup.push(firstPdf);
    expect(fs.existsSync(firstPdf)).toBe(true);

    const detail = await asSa(api().get(`/api/superadmin/templates/${created.body.id}`));
    expect(detail.status).toBe(200);
    expect(detail.body).toEqual(expect.objectContaining({
      id: created.body.id,
      name: 'Consentimiento Global Directo',
      hasPdf: true,
      requireFullRead: true,
      expirationHours: 72,
      rules: [{ keyword: 'global_kw1' }, { keyword: 'global_kw2' }],
    }));
    expect(typeof detail.body.schemaJson).toBe('string');

    const downloaded = await asSa(api().get(`/api/superadmin/templates/${created.body.id}/download`));
    expect(downloaded.status).toBe(200);

    // Edición con reemplazo de PDF y OCC
    const updatedPdf = Buffer.from(`${MINIMAL_PDF.toString('utf8')}%v2`);
    const updated = await asSa(api().put(`/api/superadmin/templates/${created.body.id}`))
      .field('name', 'Consentimiento Global Editado')
      .field('keywords', 'global_kw2')
      .field('filenamePattern', '[DNI]')
      .field('requireFullRead', 'false')
      .field('expirationHours', '24')
      .field('version', '1')
      .field('schemaJson', elements)
      .attach('pdf', updatedPdf, { filename: 'v2.pdf', contentType: 'application/pdf' });
    expect(updated.status).toBe(200);
    expect(updated.body).toEqual(expect.objectContaining({
      name: 'Consentimiento Global Editado',
      requireFullRead: false,
      expirationHours: 24,
      keywords: ['global_kw2'],
      version: 2,
    }));

    const storedAfter = await prisma.globalTemplate.findUniqueOrThrow({ where: { id: created.body.id } });
    cleanup.push(path.join(UPLOADS, storedAfter.basePdfPath!));
    expect(fs.existsSync(firstPdf)).toBe(false);
    expect(fs.readFileSync(path.join(UPLOADS, storedAfter.basePdfPath!))).toEqual(updatedPdf);

    // Conflicto de versión (OCC) devuelve 409
    const conflict = await asSa(api().put(`/api/superadmin/templates/${created.body.id}`)).send({
      name: 'Desactualizada',
      schemaJson: elements,
      version: 1,
    });
    expect(conflict.status).toBe(409);

    // Archivo que no es PDF se rechaza con 415
    const badFile = await asSa(api().post('/api/superadmin/templates'))
      .field('name', 'No PDF')
      .field('schemaJson', elements)
      .attach('pdf', Buffer.from('hola'), { filename: 'nota.txt', contentType: 'text/plain' });
    expect(badFile.status).toBe(415);

    // Validación de caducidad fuera de rango devuelve 400 sin dejar archivo huérfano
    const badExp = await asSa(api().post('/api/superadmin/templates'))
      .field('name', 'Mala caducidad')
      .field('expirationHours', '9999')
      .field('schemaJson', elements);
    expect(badExp.status).toBe(400);

    await asSa(api().delete(`/api/superadmin/templates/${created.body.id}`));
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
