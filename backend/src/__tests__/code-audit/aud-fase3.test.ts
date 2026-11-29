import '../test-db';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, prisma, sessionFor, MINIMAL_PDF } from '../helpers';
import { audit } from '../../services/audit.service';
import { DEFAULT_TENANT_SLUG } from '../../constants';

/** Regresiones de la fase 3 de AUDITORIA.md: ROB-4 (baja de departamento) y ROB-19 (PDF de plantillas huérfanos). */
const UPLOADS = path.join(process.cwd(), 'uploads');

describe('AUDITORÍA · fase 3 (backend)', () => {
  const cleanup: string[] = [];
  afterAll(async () => {
    for (const p of cleanup) fs.rmSync(p, { recursive: true, force: true });
    await prisma.$disconnect();
    removeTestDb();
  });

  describe('ROB-4 · baja de un departamento', () => {
    let token: string;
    beforeAll(async () => {
      // auditGlobal escribe en el departamento por defecto
      if (!(await prisma.tenant.findUnique({ where: { slug: DEFAULT_TENANT_SLUG } }))) await makeTenant({ slug: DEFAULT_TENANT_SLUG });
      const sa = await prisma.superAdmin.create({ data: { username: `sa-f3-${Date.now()}`, name: 'SA F3', password: await bcrypt.hash('clave-del-superadmin', 4) } });
      token = (await api().post('/api/superadmin/login').send({ username: sa.username, password: 'clave-del-superadmin' })).body.token;
    });

    it('audita la baja (con la huella final de su cadena) y mueve sus archivos a cuarentena en vez de dejarlos huérfanos', async () => {
      const { tenant } = await makeTenant();
      const pdfRel = path.join(tenant.id, 'signed', 'consentimiento.pdf');
      fs.mkdirSync(path.join(UPLOADS, path.dirname(pdfRel)), { recursive: true });
      fs.writeFileSync(path.join(UPLOADS, pdfRel), MINIMAL_PDF);
      fs.mkdirSync(path.join(UPLOADS, 'certs'), { recursive: true });
      fs.writeFileSync(path.join(UPLOADS, 'certs', `${tenant.id}.p12`), 'p12');
      cleanup.push(path.join(UPLOADS, tenant.id), path.join(UPLOADS, 'certs', `${tenant.id}.p12`));
      await prisma.document.create({ data: { tenantId: tenant.id, originPc: 'PC', filename: 'x.pdf', status: 'COMPLETED', signedPdfPath: pdfRel } });
      await audit({ tenantId: tenant.id, eventType: 'SECRET_CHANGED', operatorId: 'IT', description: 'entrada de la cadena' });
      const tip = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: tenant.id }, orderBy: { chainSeq: 'desc' } });

      const res = await api().delete(`/api/superadmin/tenants/${tenant.id}`).set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(await prisma.tenant.findUnique({ where: { id: tenant.id } })).toBeNull();

      const quarantined = fs.readdirSync(path.join(UPLOADS, '_deleted')).filter(d => d.startsWith(`${tenant.id}-`));
      expect(quarantined).toHaveLength(1);
      const dir = path.join(UPLOADS, '_deleted', quarantined[0]);
      cleanup.push(dir);
      expect(fs.existsSync(path.join(dir, 'files', 'signed', 'consentimiento.pdf'))).toBe(true);
      expect(fs.existsSync(path.join(dir, 'certificado.p12'))).toBe(true);
      expect(fs.existsSync(path.join(UPLOADS, tenant.id))).toBe(false);
      expect(fs.existsSync(path.join(UPLOADS, 'certs', `${tenant.id}.p12`))).toBe(false);

      const entry = await prisma.auditLog.findFirstOrThrow({ where: { eventType: 'TENANT_DELETED', description: { contains: tenant.id } } });
      expect(entry.operatorId).toMatch(/^SUPERADMIN:/);
      expect(entry.description).toContain('1 documento(s)');
      expect(entry.description).toContain(tip.hash!);
      expect(entry.description).toContain('_deleted');
    });

    it('SuperAdmin ya no puede borrar el departamento por defecto (aplica las mismas reglas que IT global)', async () => {
      const def = await prisma.tenant.findUniqueOrThrow({ where: { slug: DEFAULT_TENANT_SLUG } });
      const res = await api().delete(`/api/superadmin/tenants/${def.id}`).set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(400);
      expect(await prisma.tenant.findUnique({ where: { id: def.id } })).not.toBeNull();
    });
  });

  describe('ROB-19 · PDF base de plantillas', () => {
    let tenantId: string;
    let itToken: string;
    const asIt = <T extends { set: (k: string, v: string) => T }>(r: T) => r.set('X-Tenant-Id', tenantId).set('Authorization', `Bearer ${itToken}`);
    const templateFiles = () => {
      const dir = path.join(UPLOADS, tenantId, 'templates');
      return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    };

    beforeAll(async () => {
      const t = await makeTenant();
      tenantId = t.tenant.id;
      cleanup.push(path.join(UPLOADS, tenantId));
      const { user, pin } = await makeUser(tenantId, 'IT');
      itToken = await sessionFor(t.tenant, t.password, user.operatorId, pin);
    });

    const upload = (schemaJson: string) => asIt(api().post('/api/templates'))
      .field('name', 'Consentimiento').field('schemaJson', schemaJson)
      .attach('pdf', MINIMAL_PDF, { filename: 'base.pdf', contentType: 'application/pdf' });

    it('si la plantilla no se crea (datos no válidos), el PDF subido no se queda en disco', async () => {
      const res = await upload('esto no es json');
      expect(res.status).toBe(400);
      expect(templateFiles()).toEqual([]);
    });

    it('al borrar la plantilla se borra también su PDF base', async () => {
      const created = await upload('[]');
      expect(created.status).toBe(201);
      expect(templateFiles()).toHaveLength(1);
      const del = await asIt(api().delete(`/api/templates/${created.body.id}`));
      expect(del.status).toBe(204);
      expect(templateFiles()).toEqual([]);
    });
  });
});
