import '../test-db';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { loadTestPki } from '../test-pki';
import { enrollAgent, viaNginx } from '../agent-helpers';

/**
 * T-05.2b: subida del agente con certificado de cliente. En producción nginx verifica el certificado y lo pasa en
 * X-Client-Cert / X-Client-Verify (nginx-proxy.conf); aquí se simulan esas cabeceras (agent-helpers.ts).
 */
describe('T-05.2 · identidad del agente por certificado (mTLS)', () => {
  let a: Awaited<ReturnType<typeof makeTenant>>;
  let b: Awaited<ReturnType<typeof makeTenant>>;
  let itA: string;
  const uploadDirs: string[] = [];
  const sha = crypto.createHash('sha256').update(MINIMAL_PDF).digest('hex');

  const upload = (headers: Record<string, string>, pdf: Buffer = MINIMAL_PDF, key: string | null = `sha256-${sha}`) => {
    const req = api().post('/api/v1/agents/upload').set(headers);
    if (key) req.set('Idempotency-Key', key);
    return req.field('filename', 'a.pdf').field('originPc', 'PC-X').attach('pdf', pdf, { filename: 'a.pdf', contentType: 'application/pdf' });
  };

  beforeAll(async () => {
    a = await makeTenant();
    b = await makeTenant();
    await makeUser(a.tenant.id, 'IT', { operatorId: 'A-IT', pin: '1111' });
    await makeUser(b.tenant.id, 'IT', { operatorId: 'B-IT', pin: '3333' });
    itA = await sessionFor(a.tenant, a.password, 'A-IT', '1111');
    uploadDirs.push(path.join(process.cwd(), 'uploads', a.tenant.id), path.join(process.cwd(), 'uploads', b.tenant.id));
  });

  afterAll(async () => {
    for (const d of uploadDirs) fs.rmSync(d, { recursive: true, force: true });
    await prisma.$disconnect();
    removeTestDb();
  });

  it('sin certificado, con verificación fallida o con un certificado ajeno: 401', async () => {
    const { certificate } = await enrollAgent(itA, a.tenant.id, 'PC-1');
    expect((await upload({})).status).toBe(401);
    expect((await upload({ 'X-Client-Cert': encodeURIComponent(certificate) })).status).toBe(401); // sin X-Client-Verify
    expect((await upload(viaNginx(certificate, 'FAILED:unable to verify the first certificate'))).status).toBe(401);
    expect((await upload(viaNginx(certificate, 'NONE'))).status).toBe(401);
    // Certificado de la PKI de pruebas que no es de ClinicSign (sin tenantId/agentId en el SAN)
    expect((await upload(viaNginx(loadTestPki().certificatePem('agent-client')))).status).toBe(401);
    expect((await upload(viaNginx('basura'))).status).toBe(401);
  });

  it('el departamento y el agente salen del certificado; X-Tenant-Id se ignora', async () => {
    const { agentId, certificate } = await enrollAgent(itA, a.tenant.id, 'PC-2');
    const res = await upload({ ...viaNginx(certificate), 'X-Tenant-Id': b.tenant.id, 'X-Agent-Version': '2.0.1' });
    expect(res.status).toBe(201);
    const doc = await prisma.document.findUniqueOrThrow({ where: { id: res.body.document.id } });
    expect(doc.tenantId).toBe(a.tenant.id);
    expect(doc.sourceAgent).toBe(agentId);
    expect(doc.contentSha256).toBe(sha);

    const agent = await prisma.agent.findUniqueOrThrow({ where: { id: agentId } });
    expect(agent.lastSeenAt).not.toBeNull();
    expect(agent.agentVersion).toBe('2.0.1');
  });

  it('la Idempotency-Key es obligatoria y el mismo PDF del mismo agente es duplicado (409)', async () => {
    const { certificate } = await enrollAgent(itA, a.tenant.id, 'PC-3');
    const h = viaNginx(certificate);
    expect((await upload(h, MINIMAL_PDF, null)).status).toBe(400);
    expect((await upload(h)).status).toBe(201);
    expect((await upload(h)).status).toBe(409);
    // otro agente del mismo departamento puede subir el mismo PDF
    const other = await enrollAgent(itA, a.tenant.id, 'PC-4');
    expect((await upload(viaNginx(other.certificate))).status).toBe(201);
  });

  it('un agente revocado deja de poder subir en la siguiente petición', async () => {
    const { agentId, certificate } = await enrollAgent(itA, a.tenant.id, 'PC-5');
    const h = viaNginx(certificate);
    const pdf2 = Buffer.concat([MINIMAL_PDF, Buffer.from('\n% variante\n')]);
    const key2 = `sha256-${crypto.createHash('sha256').update(pdf2).digest('hex')}`;
    expect((await upload(h)).status).toBe(201);
    const rev = await api().post(`/api/settings/agents/${agentId}/revoke`).set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${itA}`);
    expect(rev.status).toBe(200);
    expect((await upload(h, pdf2, key2)).status).toBe(401);
  });

  it('la clave compartida retirada ya no autentica: sin sesión ni certificado, 401', async () => {
    const res = await api().post('/api/documents/upload').set('X-Tenant-Id', a.tenant.id).set('X-Local-Agent-Token', 'a'.repeat(64))
      .field('filename', 'l.pdf').field('originPc', 'PC-LEGACY').attach('pdf', MINIMAL_PDF, { filename: 'l.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(401);
    expect(await prisma.document.count({ where: { tenantId: a.tenant.id, originPc: 'PC-LEGACY' } })).toBe(0);
  });
});
