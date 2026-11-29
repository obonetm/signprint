import '../test-db';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { generateAgentKey } from '../../services/agent-key.service';
import { runAsTenant } from '../../lib/tenant-context';

/** T-05.3b: el agente envía Idempotency-Key (sha256-<hex>); el mismo PDF del mismo agente se rechaza como duplicado. */
describe('T-05.3b · rechazo de duplicados por hash y agente', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let agentKey: string;
  const sha = crypto.createHash('sha256').update(MINIMAL_PDF).digest('hex');
  const uploadDirs: string[] = [];

  const upload = (originPc: string, headers: Record<string, string> = {}, pdf: Buffer = MINIMAL_PDF) =>
    api().post('/api/documents/upload').set('X-Tenant-Id', t.tenant.id).set('X-Local-Agent-Token', agentKey).set(headers)
      .field('filename', 'a.pdf').field('originPc', originPc)
      .attach('pdf', pdf, { filename: 'a.pdf', contentType: 'application/pdf' });

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'IT', { operatorId: 'IT-1', pin: '1111' });
    await sessionFor(t.tenant, t.password, 'IT-1', '1111');
    agentKey = await runAsTenant(t.tenant.id, () => generateAgentKey(t.tenant.id));
    uploadDirs.push(path.join(process.cwd(), 'uploads', t.tenant.id));
  });

  afterAll(async () => {
    for (const d of uploadDirs) fs.rmSync(d, { recursive: true, force: true });
    await prisma.$disconnect();
    removeTestDb();
  });

  it('la primera subida con Idempotency-Key se acepta y guarda hash y agente', async () => {
    const res = await upload('PC-1', { 'Idempotency-Key': `sha256-${sha}` });
    expect(res.status).toBe(201);
    const doc = await prisma.document.findUniqueOrThrow({ where: { id: res.body.document.id } });
    expect(doc.contentSha256).toBe(sha);
    expect(doc.sourceAgent).toBe('PC-1');
  });

  it('el mismo PDF del mismo agente se rechaza con 409 y no crea otro documento', async () => {
    const before = await prisma.document.count({ where: { tenantId: t.tenant.id } });
    const res = await upload('PC-1', { 'Idempotency-Key': `sha256-${sha}` });
    expect(res.status).toBe(409);
    expect(await prisma.document.count({ where: { tenantId: t.tenant.id } })).toBe(before);
  });

  it('el mismo PDF desde otro agente se acepta', async () => {
    const res = await upload('PC-2', { 'Idempotency-Key': `sha256-${sha}` });
    expect(res.status).toBe(201);
  });

  it('un hash que no coincide con el archivo se rechaza con 422', async () => {
    const res = await upload('PC-3', { 'Idempotency-Key': `sha256-${'0'.repeat(64)}` });
    expect(res.status).toBe(422);
  });

  it('una Idempotency-Key mal formada se rechaza con 400', async () => {
    const res = await upload('PC-3', { 'Idempotency-Key': 'cualquier-cosa' });
    expect(res.status).toBe(400);
  });

  it('fuera de la ventana de duplicados se acepta de nuevo', async () => {
    await prisma.document.updateMany({
      where: { tenantId: t.tenant.id, sourceAgent: 'PC-1' },
      data: { createdAt: new Date(Date.now() - 3 * 60 * 60 * 1000) },
    });
    const res = await upload('PC-1', { 'Idempotency-Key': `sha256-${sha}` });
    expect(res.status).toBe(201);
  });

  it('sin Idempotency-Key (clientes anteriores) no se comprueban duplicados', async () => {
    expect((await upload('PC-9')).status).toBe(201);
    expect((await upload('PC-9')).status).toBe(201);
  });
});
