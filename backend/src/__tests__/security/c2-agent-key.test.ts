import '../test-db';
import fs from 'fs';
import path from 'path';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { agentUpload, enrollAgent } from '../agent-helpers';

/**
 * Regresión de C2 / PoC P10: el agente de ingesta no tiene ningún secreto global ni por defecto. Desde que se retiró la
 * clave compartida por departamento, cada PC se identifica con su propio certificado de cliente (T-05.1/T-05.2); la
 * cobertura completa del certificado está en plan/t05-2-mtls-upload.test.ts.
 */
describe('C2 · identidad del agente de ingesta', () => {
  let a: Awaited<ReturnType<typeof makeTenant>>;
  let b: Awaited<ReturnType<typeof makeTenant>>;
  let itTokenA: string;
  let nurseTokenA: string;
  const uploadDirs: string[] = [];

  const panelUpload = (tenantId: string, headers: Record<string, string> = {}) =>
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

  it('P10: ni el antiguo secreto por defecto ni una clave compartida autentican al agente', async () => {
    expect((await panelUpload(b.tenant.id, { 'X-Local-Agent-Token': 'dev_agent_secret_123' })).status).toBe(401);
    expect((await panelUpload(a.tenant.id, { 'X-Local-Agent-Token': 'a'.repeat(64) })).status).toBe(401);
    expect(await prisma.document.count({ where: { originPc: 'PC-ATACANTE' } })).toBe(0);
  });

  it('la generación de la clave compartida ya no existe', async () => {
    const res = await api().post('/api/settings/agent-key').set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${itTokenA}`);
    expect(res.status).toBe(404);
  });

  it('solo IT puede emitir códigos de registro de agentes', async () => {
    const res = await api().post('/api/v1/agents/enrollment-codes').set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${nurseTokenA}`);
    expect(res.status).toBe(403);
  });

  it('un agente registrado sube a SU departamento aunque pida otro', async () => {
    const { certificate } = await enrollAgent(itTokenA, a.tenant.id, 'PC-A');
    const res = await agentUpload(certificate, { headers: { 'X-Tenant-Id': b.tenant.id } });
    expect(res.status).toBe(201);
    const doc = await prisma.document.findUniqueOrThrow({ where: { id: res.body.document.id } });
    expect(doc.tenantId).toBe(a.tenant.id);
  });
});
