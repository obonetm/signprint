import '../test-db';
import fs from 'fs';
import path from 'path';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';

/** Regresión de C2 / PoC P10: sin secreto global ni valor por defecto; clave por departamento. */
describe('C2 · clave del agente de ingesta', () => {
  let a: Awaited<ReturnType<typeof makeTenant>>;
  let b: Awaited<ReturnType<typeof makeTenant>>;
  let itTokenA: string;
  let nurseTokenA: string;
  const uploadDirs: string[] = [];

  const upload = (tenantId: string, headers: Record<string, string> = {}) =>
    api().post('/api/documents/upload').set('X-Tenant-Id', tenantId).set(headers)
      .field('filename', 'poc.pdf').field('originPc', 'PC-ATACANTE')
      .attach('pdf', MINIMAL_PDF, { filename: 'a.pdf', contentType: 'application/pdf' });

  beforeAll(async () => {
    a = await makeTenant();
    b = await makeTenant();
    await makeUser(a.tenant.id, 'IT', { operatorId: 'A-IT', pin: '1111' });
    await makeUser(a.tenant.id, 'nurse', { operatorId: 'A-ENF', pin: '2222' });
    itTokenA = await sessionFor(a.tenant, a.password, 'A-IT', '1111');
    nurseTokenA = await sessionFor(a.tenant, a.password, 'A-ENF', '2222');
    uploadDirs.push(path.join(process.cwd(), 'uploads', a.tenant.id), path.join(process.cwd(), 'uploads', b.tenant.id));
  });

  afterAll(async () => {
    for (const d of uploadDirs) fs.rmSync(d, { recursive: true, force: true });
    await prisma.$disconnect();
    removeTestDb();
  });

  it('P10: el antiguo secreto por defecto ya no autentica al agente', async () => {
    const res = await upload(b.tenant.id, { 'X-Local-Agent-Token': 'dev_agent_secret_123' });
    expect(res.status).toBe(401);
  });

  it('sin clave configurada en el departamento el agente no puede subir', async () => {
    const res = await upload(a.tenant.id, { 'X-Local-Agent-Token': 'cualquier-cosa' });
    expect(res.status).toBe(401);
  });

  it('solo un perfil IT puede generar la clave', async () => {
    const res = await api().post('/api/settings/agent-key').set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${nurseTokenA}`);
    expect(res.status).toBe(403);
  });

  it('IT genera la clave; solo se guarda su hash y el agente puede subir con ella', async () => {
    const gen = await api().post('/api/settings/agent-key').set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${itTokenA}`);
    expect(gen.status).toBe(201);
    const key: string = gen.body.agentKey;
    expect(key).toMatch(/^[0-9a-f]{64}$/);

    const stored = await prisma.setting.findUnique({ where: { tenantId_key: { tenantId: a.tenant.id, key: 'agent_key_hash' } } });
    expect(stored?.value).toBeDefined();
    expect(stored?.value).not.toBe(key);
    expect(stored?.value).toMatch(/^[0-9a-f]{64}$/);

    const ok = await upload(a.tenant.id, { 'X-Local-Agent-Token': key });
    expect(ok.status).toBe(201);
  });

  it('la clave de un departamento no vale en otro', async () => {
    const gen = await api().post('/api/settings/agent-key').set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${itTokenA}`);
    const res = await upload(b.tenant.id, { 'X-Local-Agent-Token': gen.body.agentKey });
    expect(res.status).toBe(401);
  });

  it('rotar la clave invalida la anterior', async () => {
    const first = (await api().post('/api/settings/agent-key').set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${itTokenA}`)).body.agentKey;
    const second = (await api().post('/api/settings/agent-key').set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${itTokenA}`)).body.agentKey;
    expect((await upload(a.tenant.id, { 'X-Local-Agent-Token': first })).status).toBe(401);
    expect((await upload(a.tenant.id, { 'X-Local-Agent-Token': second })).status).toBe(201);
  });

  it('el hash no se expone en GET /api/settings ni se puede escribir a mano', async () => {
    const list = await api().get('/api/settings').set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${nurseTokenA}`);
    expect(list.status).toBe(200);
    expect(list.body).not.toHaveProperty('agent_key_hash');

    const put = await api().put('/api/settings/agent_key_hash').set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${itTokenA}`).send({ value: 'a'.repeat(64) });
    expect(put.status).toBe(400);
  });
});
