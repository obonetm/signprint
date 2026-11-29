import '../test-db';
import { removeTestDb } from '../test-db';
import http from 'http';
import crypto from 'crypto';
import { api, makeTenant, makeUser, sessionFor, MINIMAL_PDF, prisma, jsonRead } from '../helpers';
import { processQueue, signPayload, enqueueEvent, isHostAllowed } from '../../services/webhook.service';

/**
 * D1 · API v1 (claves por departamento, permisos, aislamiento, subida con externalId, cancelación) y
 * D2 · webhooks (lista de hosts permitidos, firma HMAC, cola con reintentos).
 */
describe('D1/D2 · API v1 y webhooks', () => {
  afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

  async function itSession() {
    const t = await makeTenant();
    const { user, pin } = await makeUser(t.tenant.id, 'IT');
    const token = await sessionFor(t.tenant, t.password, user.operatorId, pin);
    return { ...t, token };
  }
  async function newKey(s: { tenant: { id: string }; token: string }, scopes: string[]) {
    const res = await api().post('/api/settings/api-keys').set('X-Tenant-Id', s.tenant.id).set('Authorization', `Bearer ${s.token}`).send({ name: 'HIS', scopes });
    expect(res.status).toBe(201);
    return res.body.key as string;
  }
  const upload = (key: string, fields: Record<string, string> = {}) => {
    let req = api().post('/api/v1/documents').set('Authorization', `Bearer ${key}`).attach('pdf', MINIMAL_PDF, { filename: 'c.pdf', contentType: 'application/pdf' });
    for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
    return req;
  };

  it('la clave solo se muestra al crearla y en BD se guarda su hash', async () => {
    const s = await itSession();
    const key = await newKey(s, ['documents:read']);
    expect(key).toMatch(/^clinicsign_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/);
    const row = await prisma.apiKey.findFirstOrThrow({ where: { tenantId: s.tenant.id } });
    expect(row.keyHash).toBe(crypto.createHash('sha256').update(key).digest('hex'));
    const list = await api().get('/api/settings/api-keys').set('X-Tenant-Id', s.tenant.id).set('Authorization', `Bearer ${s.token}`);
    expect(JSON.stringify(list.body)).not.toContain(key);
  });

  it('sin clave, con una clave falsa o revocada responde 401; sin el permiso, 403', async () => {
    const s = await itSession();
    expect((await api().get('/api/v1/documents')).status).toBe(401);
    expect((await api().get('/api/v1/documents').set('Authorization', 'Bearer clinicsign_000000000000_' + 'a'.repeat(43))).status).toBe(401);
    const key = await newKey(s, ['documents:read']);
    expect((await api().get('/api/v1/documents').set('X-Api-Key', key)).status).toBe(200);
    expect((await upload(key)).status).toBe(403);
    const { id } = await prisma.apiKey.findFirstOrThrow({ where: { tenantId: s.tenant.id } });
    await api().delete(`/api/settings/api-keys/${id}`).set('X-Tenant-Id', s.tenant.id).set('Authorization', `Bearer ${s.token}`);
    expect((await api().get('/api/v1/documents').set('X-Api-Key', key)).status).toBe(401);
  });

  it('crea un documento con externalId (único), sin datos del paciente en la respuesta, y lo cancela', async () => {
    const s = await itSession();
    const key = await newKey(s, ['documents:create', 'documents:read']);
    const patient = JSON.stringify({ nhc: '123456', nombre: 'Ana', apellido1: 'García' });
    const res = await upload(key, { externalId: 'HIS-1', patient, filename: 'consentimiento.pdf' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ externalId: 'HIS-1', status: 'PENDING', filename: 'consentimiento.pdf' });
    expect(JSON.stringify(res.body)).not.toContain('123456');
    const stored = await prisma.document.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(jsonRead(stored.extractedMetadata)).toMatchObject({ NHC: '123456', NOMBRE: 'Ana' });

    expect((await upload(key, { externalId: 'HIS-1' })).body.error.code).toBe('DUPLICATE_EXTERNAL_ID');
    expect((await upload(key, { patient: '{"nhc":"<script>"}' })).status).toBe(400);

    const byExt = await api().get('/api/v1/documents?externalId=HIS-1').set('X-Api-Key', key);
    expect(byExt.body.items).toHaveLength(1);
    expect((await api().get(`/api/v1/documents/${res.body.id}/signed-pdf`).set('X-Api-Key', key)).status).toBe(409);

    const cancel = await api().post(`/api/v1/documents/${res.body.id}/cancel`).set('X-Api-Key', key);
    expect(cancel.status).toBe(200);
    expect(cancel.body.status).toBe('CANCELLED');
    expect((await api().post(`/api/v1/documents/${res.body.id}/cancel`).set('X-Api-Key', key)).status).toBe(409);
  });

  it('una clave no ve ni usa nada de otro departamento', async () => {
    const a = await itSession();
    const b = await itSession();
    const keyA = await newKey(a, ['documents:create', 'documents:read']);
    const keyB = await newKey(b, ['documents:create', 'documents:read']);
    const doc = (await upload(keyA)).body;
    expect((await api().get(`/api/v1/documents/${doc.id}`).set('X-Api-Key', keyB)).status).toBe(404);
    expect((await api().post(`/api/v1/documents/${doc.id}/cancel`).set('X-Api-Key', keyB)).status).toBe(404);
    const template = await prisma.template.create({ data: { tenantId: a.tenant.id, name: 'T', schemaJson: [] } });
    expect((await upload(keyB, { templateId: template.id })).body.error.code).toBe('TEMPLATE_NOT_FOUND');
  });

  it('la especificación OpenAPI es pública y describe las rutas', async () => {
    const res = await api().get('/api/v1/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.1.0');
    expect(Object.keys(res.body.paths)).toEqual(expect.arrayContaining(['/documents', '/documents/{id}/signed-pdf', '/webhooks']));
  });

  describe('webhooks', () => {
    const env = { ...process.env };
    afterEach(() => { process.env = { ...env }; });

    it('solo admite destinos de WEBHOOK_ALLOWED_HOSTS y HTTPS', async () => {
      const s = await itSession();
      const create = (url: string) => api().post('/api/settings/webhooks').set('X-Tenant-Id', s.tenant.id).set('Authorization', `Bearer ${s.token}`).send({ url, events: ['*'] });
      delete process.env.WEBHOOK_ALLOWED_HOSTS;
      expect((await create('https://his.hospital.local/hook')).body.code).toBe('WEBHOOK_HOSTS_NOT_CONFIGURED');
      process.env.WEBHOOK_ALLOWED_HOSTS = '*.hospital.local';
      expect((await create('https://evil.example.com/hook')).body.code).toBe('HOST_NOT_ALLOWED');
      expect((await create('http://his.hospital.local/hook')).body.code).toBe('INVALID_URL');
      const ok = await create('https://his.hospital.local/hook');
      expect(ok.status).toBe(201);
      expect(ok.body.secret).toMatch(/^whsec_/);
      expect(isHostAllowed('hospital.local', ['*.hospital.local'])).toBe(false);
    });

    it('entrega firmada (HMAC) y reintento con espera tras un fallo', async () => {
      const received: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];
      let fail = true;
      const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => { received.push({ headers: req.headers, body }); res.statusCode = fail ? 500 : 204; res.end(); });
      });
      await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
      const port = (server.address() as { port: number }).port;
      try {
        process.env.WEBHOOK_ALLOWED_HOSTS = '127.0.0.1';
        process.env.WEBHOOK_ALLOW_HTTP = 'true';
        const s = await itSession();
        const hook = await api().post('/api/settings/webhooks').set('X-Tenant-Id', s.tenant.id).set('Authorization', `Bearer ${s.token}`)
          .send({ url: `http://127.0.0.1:${port}/hook`, events: ['document.created'] });
        expect(hook.status).toBe(201);
        const doc = await prisma.document.create({ data: { tenantId: s.tenant.id, originPc: 'PC', filename: 'x.pdf', externalId: 'E-9' } });

        expect(await enqueueEvent(s.tenant.id, 'document.created', doc.id)).toBe(1);
        expect(await enqueueEvent(s.tenant.id, 'document.completed', doc.id)).toBe(0); // no suscrito
        await processQueue();
        let delivery = await prisma.webhookDelivery.findFirstOrThrow({ where: { tenantId: s.tenant.id } });
        expect(delivery).toMatchObject({ status: 'PENDING', attempts: 1, lastStatus: 500 });
        expect(delivery.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 50_000);

        const [first] = received;
        const ts = Number(first.headers['x-clinicsign-timestamp']);
        expect(first.headers['x-clinicsign-signature']).toBe(signPayload(hook.body.secret, ts, first.body));
        expect(JSON.parse(first.body)).toMatchObject({ event: 'document.created', data: { id: doc.id, externalId: 'E-9' } });

        fail = false;
        await prisma.webhookDelivery.update({ where: { id: delivery.id }, data: { nextAttemptAt: new Date() } });
        await processQueue();
        delivery = await prisma.webhookDelivery.findFirstOrThrow({ where: { id: delivery.id } });
        expect(delivery).toMatchObject({ status: 'DELIVERED', attempts: 2 });
        expect(received[1].headers['x-clinicsign-delivery']).toBe(first.headers['x-clinicsign-delivery']);
      } finally {
        server.close();
      }
    });
  });
});
