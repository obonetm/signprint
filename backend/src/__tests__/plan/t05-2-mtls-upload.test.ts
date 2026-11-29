import '../test-db';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import * as x509 from '@peculiar/x509';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { loadTestPki } from '../test-pki';
import { generateAgentKey } from '../../services/agent-key.service';
import { runAsTenant } from '../../lib/tenant-context';

/**
 * T-05.2b: subida del agente con certificado de cliente. En producción nginx verifica el certificado y lo pasa en
 * X-Client-Cert / X-Client-Verify (nginx-proxy.conf); aquí se simulan esas cabeceras.
 */
describe('T-05.2 · identidad del agente por certificado (mTLS)', () => {
  let a: Awaited<ReturnType<typeof makeTenant>>;
  let b: Awaited<ReturnType<typeof makeTenant>>;
  let itA: string;
  const uploadDirs: string[] = [];
  const sha = crypto.createHash('sha256').update(MINIMAL_PDF).digest('hex');
  const savedLegacy = process.env.AGENT_KEY_LEGACY_UNTIL;

  async function enrollAgent(token: string, tenantId: string, hostname: string): Promise<{ agentId: string; certificate: string }> {
    const alg = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
    const keys = await crypto.webcrypto.subtle.generateKey(alg, true, ['sign', 'verify']) as crypto.webcrypto.CryptoKeyPair;
    const csr = await x509.Pkcs10CertificateRequestGenerator.create({ name: 'CN=x', keys, signingAlgorithm: alg }, crypto.webcrypto as never);
    const code = (await api().post('/api/v1/agents/enrollment-codes').set('X-Tenant-Id', tenantId).set('Authorization', `Bearer ${token}`)).body.code;
    const res = await api().post('/api/v1/agents/enroll').send({ code, csr: csr.toString('pem'), hostname });
    expect(res.status).toBe(201);
    return { agentId: res.body.agentId, certificate: res.body.certificate };
  }

  /** Lo que haría nginx tras verificar el certificado. */
  const viaNginx = (certPem: string, verify = 'SUCCESS') => ({ 'X-Client-Verify': verify, 'X-Client-Cert': encodeURIComponent(certPem) });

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
    if (savedLegacy === undefined) delete process.env.AGENT_KEY_LEGACY_UNTIL; else process.env.AGENT_KEY_LEGACY_UNTIL = savedLegacy;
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

  it('retirada progresiva de AGENT_KEY: vale hasta AGENT_KEY_LEGACY_UNTIL y después se rechaza', async () => {
    const agentKey = await runAsTenant(a.tenant.id, () => generateAgentKey(a.tenant.id));
    const legacy = (pdf: Buffer) => api().post('/api/documents/upload').set('X-Tenant-Id', a.tenant.id).set('X-Local-Agent-Token', agentKey)
      .field('filename', 'l.pdf').field('originPc', 'PC-LEGACY').attach('pdf', pdf, { filename: 'l.pdf', contentType: 'application/pdf' });

    delete process.env.AGENT_KEY_LEGACY_UNTIL;
    expect((await legacy(MINIMAL_PDF)).status).toBe(201); // sin fecha: transición abierta

    process.env.AGENT_KEY_LEGACY_UNTIL = '2999-12-31';
    expect((await legacy(MINIMAL_PDF)).status).toBe(201);

    process.env.AGENT_KEY_LEGACY_UNTIL = '2020-01-01';
    expect((await legacy(MINIMAL_PDF)).status).toBe(401);
  });
});
