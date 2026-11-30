import '../test-db';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { removeTestDb } from '../test-db';
import { makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { agentUpload, enrollAgent } from '../agent-helpers';

/** T-05.3b: el agente envía Idempotency-Key (sha256-<hex>); el mismo PDF del mismo agente se rechaza como duplicado. */
describe('T-05.3b · rechazo de duplicados por hash y agente', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let agent1: { agentId: string; certificate: string };
  let agent2: { agentId: string; certificate: string };
  const sha = crypto.createHash('sha256').update(MINIMAL_PDF).digest('hex');
  const uploadDirs: string[] = [];

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'IT', { operatorId: 'IT-1', pin: '1111' });
    const it = await sessionFor(t.tenant, t.password, 'IT-1', '1111');
    agent1 = await enrollAgent(it, t.tenant.id, 'PC-1');
    agent2 = await enrollAgent(it, t.tenant.id, 'PC-2');
    uploadDirs.push(path.join(process.cwd(), 'uploads', t.tenant.id));
  });

  afterAll(async () => {
    for (const d of uploadDirs) fs.rmSync(d, { recursive: true, force: true });
    await prisma.$disconnect();
    removeTestDb();
  });

  it('la primera subida se acepta y guarda el hash y el agente del certificado', async () => {
    const res = await agentUpload(agent1.certificate);
    expect(res.status).toBe(201);
    const doc = await prisma.document.findUniqueOrThrow({ where: { id: res.body.document.id } });
    expect(doc.contentSha256).toBe(sha);
    expect(doc.sourceAgent).toBe(agent1.agentId);
  });

  it('el mismo PDF del mismo agente se rechaza con 409 y no crea otro documento', async () => {
    const before = await prisma.document.count({ where: { tenantId: t.tenant.id } });
    const res = await agentUpload(agent1.certificate);
    expect(res.status).toBe(409);
    expect(await prisma.document.count({ where: { tenantId: t.tenant.id } })).toBe(before);
  });

  it('el mismo PDF desde otro agente se acepta', async () => {
    expect((await agentUpload(agent2.certificate)).status).toBe(201);
  });

  it('un hash que no coincide con el archivo se rechaza con 422', async () => {
    const pdf = Buffer.concat([MINIMAL_PDF, Buffer.from('\n% otro\n')]);
    expect((await agentUpload(agent1.certificate, { pdf, idempotencyKey: `sha256-${'0'.repeat(64)}` })).status).toBe(422);
  });

  it('una Idempotency-Key mal formada se rechaza con 400', async () => {
    expect((await agentUpload(agent1.certificate, { idempotencyKey: 'cualquier-cosa' })).status).toBe(400);
  });

  it('sin Idempotency-Key se rechaza con 400', async () => {
    expect((await agentUpload(agent1.certificate, { idempotencyKey: null })).status).toBe(400);
  });

  it('fuera de la ventana de duplicados se acepta de nuevo', async () => {
    await prisma.document.updateMany({
      where: { tenantId: t.tenant.id, sourceAgent: agent1.agentId },
      data: { createdAt: new Date(Date.now() - 3 * 60 * 60 * 1000) },
    });
    expect((await agentUpload(agent1.certificate)).status).toBe(201);
  });
});
