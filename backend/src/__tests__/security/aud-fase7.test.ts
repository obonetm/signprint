import '../test-db';
import bcrypt from 'bcryptjs';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, prisma, sessionFor } from '../helpers';
import { DEFAULT_TENANT_SLUG } from '../../constants';

/** AUDITORIA fase 7: listado de documentos (SEC-2), CRUD de departamentos (DUP-2) y validación (CFG-5). */
describe('AUDITORÍA · fase 7 (API y datos)', () => {
  afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

  describe('SEC-2 · GET /api/documents', () => {
    let t: Awaited<ReturnType<typeof makeTenant>>;
    let token: string;
    const list = (query = '') => api().get(`/api/documents${query}`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`);

    beforeAll(async () => {
      t = await makeTenant();
      const { user, pin } = await makeUser(t.tenant.id, 'nurse');
      token = await sessionFor(t.tenant, t.password, user.operatorId, pin);
      for (let i = 0; i < 3; i++) {
        await prisma.document.create({
          data: {
            tenantId: t.tenant.id, originPc: 'PC', filename: `d${i}.pdf`, status: 'COMPLETED', createdAt: new Date(Date.now() - i * 60_000),
            encryptedVector: 'VECTOR-CIFRADO', signNonceHash: 'HASH-NONCE', evidenceJson: '{"x":1}', sealJson: '{"certificate":null}',
          },
        });
      }
    });

    it('no devuelve el vector biométrico, el hash del nonce, las evidencias ni el sello', async () => {
      const res = await list('?status=COMPLETED');
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(3);
      const text = JSON.stringify(res.body);
      for (const secret of ['VECTOR-CIFRADO', 'HASH-NONCE', 'encryptedVector', 'signNonceHash', 'evidenceJson', 'sealJson']) {
        expect(text).not.toContain(secret);
      }
      expect(res.body[0]).toMatchObject({ id: expect.any(String), filename: 'd0.pdf', status: 'COMPLETED', version: expect.any(Number) });
    });

    it('pagina con limit y el cursor de X-Next-Cursor, del más reciente al más antiguo', async () => {
      const first = await list('?status=COMPLETED&limit=2');
      expect(first.body.map((d: { filename: string }) => d.filename)).toEqual(['d0.pdf', 'd1.pdf']);
      const cursor = first.headers['x-next-cursor'];
      expect(cursor).toBe(first.body[1].id);
      const second = await list(`?status=COMPLETED&limit=2&cursor=${cursor}`);
      expect(second.body.map((d: { filename: string }) => d.filename)).toEqual(['d2.pdf']);
      expect(second.headers['x-next-cursor']).toBeUndefined();
    });

    it('incluye quién firmó (columna «operador» del histórico), sin la descripción de la auditoría', async () => {
      const doc = await prisma.document.findFirstOrThrow({ where: { tenantId: t.tenant.id, filename: 'd0.pdf' } });
      await prisma.auditLog.create({ data: { tenantId: t.tenant.id, documentId: doc.id, eventType: 'DOCUMENT_SIGNED', operatorId: 'ENF-F7', description: 'Firmado por Ana García' } });
      const row = (await list('?status=COMPLETED')).body.find((d: { id: string }) => d.id === doc.id);
      expect(row.auditLogs).toEqual([expect.objectContaining({ eventType: 'DOCUMENT_SIGNED', operatorId: 'ENF-F7' })]);
      expect(JSON.stringify(row)).not.toContain('Ana García');
    });

    it('rechaza un estado o un tamaño de página no válidos (400)', async () => {
      expect((await list('?status=BORRADO')).status).toBe(400);
      expect((await list('?limit=100000')).status).toBe(400);
    });
  });

  describe('DUP-2 · departamentos: mismas reglas para IT global y SuperAdmin', () => {
    let saToken: string;
    beforeAll(async () => {
      if (!(await prisma.tenant.findUnique({ where: { slug: DEFAULT_TENANT_SLUG } }))) await makeTenant({ slug: DEFAULT_TENANT_SLUG });
      const sa = await prisma.superAdmin.create({ data: { username: `sa-f7-${Date.now()}`, name: 'SA F7', password: await bcrypt.hash('clave-del-superadmin', 4) } });
      saToken = (await api().post('/api/superadmin/login').send({ username: sa.username, password: 'clave-del-superadmin' })).body.token;
    });
    const sa = (r: ReturnType<ReturnType<typeof api>['post']>) => r.set('Authorization', `Bearer ${saToken}`);

    it('SuperAdmin: contraseña corta o código no válido → 400 (antes se aceptaban)', async () => {
      const short = await sa(api().post('/api/superadmin/tenants')).send({ name: 'Corta', slug: `corta-${Date.now()}`, password: 'corta' });
      expect(short.status).toBe(400);
      expect(short.body.code).toBe('WEAK_SECRET');
      const badSlug = await sa(api().post('/api/superadmin/tenants')).send({ name: 'Rara', slug: 'con espacios', password: 'una-clave-larga-1' });
      expect(badSlug.status).toBe(400);
    });

    it('SuperAdmin: el alta y los cambios quedan en la auditoría global; el departamento por defecto no se desactiva', async () => {
      const created = await sa(api().post('/api/superadmin/tenants')).send({ name: 'F7', slug: `f7-${Date.now()}`, password: 'una-clave-larga-1' });
      expect(created.status).toBe(201);
      expect(created.body.plan).toBe('pro');
      const changed = await sa(api().put(`/api/superadmin/tenants/${created.body.id}`)).send({ isActive: false });
      expect(changed.body.isActive).toBe(false);
      const entries = await prisma.auditLog.findMany({ where: { eventType: 'TENANT_CHANGED', description: { contains: created.body.id } } });
      expect(entries.map(e => e.description).join(' | ')).toMatch(/creado.*\|.*desactivado/);

      const def = await prisma.tenant.findUniqueOrThrow({ where: { slug: DEFAULT_TENANT_SLUG } });
      const res = await sa(api().put(`/api/superadmin/tenants/${def.id}`)).send({ isActive: false });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('DEFAULT_TENANT_PROTECTED');
    });
  });

  describe('CFG-5 · perfil del centro (se sirve sin sesión)', () => {
    it('rechaza un logo que no es una URL http(s) ni una imagen PNG/JPEG/WebP, y un nombre vacío', async () => {
      // El perfil del centro solo lo cambia IT del departamento por defecto
      const pwd = 'clave-departamento-93';
      const def = await prisma.tenant.update({ where: { slug: DEFAULT_TENANT_SLUG }, data: { password: await bcrypt.hash(pwd, 4), mustChangeSecret: false } });
      const { user, pin } = await makeUser(def.id, 'IT');
      const token = await sessionFor(def, pwd, user.operatorId, pin);
      const put = (body: object) => api().put('/api/settings/tenant-profile').set('X-Tenant-Id', def.id).set('Authorization', `Bearer ${token}`).send(body);
      for (const logoUrl of ['javascript:alert(1)', 'data:image/svg+xml;base64,PHN2Zz4=', '"><script>']) {
        expect((await put({ logoUrl })).status).toBe(400);
      }
      expect((await put({ name: '   ' })).status).toBe(400);
      expect((await put({ name: 'Hospital F7', logoUrl: 'data:image/png;base64,iVBORw0KGgo=' })).status).toBe(200);
    });
  });
});
