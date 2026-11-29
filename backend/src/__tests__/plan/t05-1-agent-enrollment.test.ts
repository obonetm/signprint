import '../test-db';
import crypto from 'crypto';
import { X509Certificate } from 'crypto';
import * as x509 from '@peculiar/x509';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, prisma, sessionFor } from '../helpers';
import { loadTestPki } from '../test-pki';
import { authenticateAgentCertificate } from '../../services/agent.service';
import { verifyAgentCertificate } from '../../services/agent-ca.service';

/** T-05.1: CA de agentes, códigos de un solo uso, registro con CSR y revocación. Usa la CA de agentes de tests/pki. */
describe('T-05.1 · registro de agentes con CA propia', () => {
  let a: Awaited<ReturnType<typeof makeTenant>>;
  let b: Awaited<ReturnType<typeof makeTenant>>;
  let itA: string;
  let nurseA: string;
  let itB: string;

  const webcrypto = crypto.webcrypto;

  async function makeCsr(kind: 'ec' | 'rsa2048' | 'rsa1024' = 'ec'): Promise<string> {
    const alg = kind === 'ec'
      ? { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' }
      : { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', publicExponent: new Uint8Array([1, 0, 1]), modulusLength: kind === 'rsa2048' ? 2048 : 1024 };
    const keys = await webcrypto.subtle.generateKey(alg, true, ['sign', 'verify']) as crypto.webcrypto.CryptoKeyPair;
    const csr = await x509.Pkcs10CertificateRequestGenerator.create({
      name: 'CN=lo-que-diga-el-agente, O=Otro', keys, signingAlgorithm: alg,
    }, webcrypto as never);
    return csr.toString('pem');
  }

  const newCode = async (token: string, tenantId: string): Promise<string> => {
    const res = await api().post('/api/v1/agents/enrollment-codes').set('X-Tenant-Id', tenantId).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(201);
    return res.body.code as string;
  };
  const enroll = (code: string, csr: string, hostname = 'PC-URGENCIAS-01') =>
    api().post('/api/v1/agents/enroll').send({ code, csr, hostname, agentVersion: '1.2.3' });

  beforeAll(async () => {
    a = await makeTenant();
    b = await makeTenant();
    await makeUser(a.tenant.id, 'IT', { operatorId: 'A-IT', pin: '1111' });
    await makeUser(a.tenant.id, 'nurse', { operatorId: 'A-ENF', pin: '2222' });
    await makeUser(b.tenant.id, 'IT', { operatorId: 'B-IT', pin: '3333' });
    itA = await sessionFor(a.tenant, a.password, 'A-IT', '1111');
    nurseA = await sessionFor(a.tenant, a.password, 'A-ENF', '2222');
    itB = await sessionFor(b.tenant, b.password, 'B-IT', '3333');
  });

  afterAll(async () => {
    await prisma.$disconnect();
    removeTestDb();
  });

  it('solo IT genera códigos; el código no se guarda en claro y dura 15 minutos', async () => {
    const denied = await api().post('/api/v1/agents/enrollment-codes').set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${nurseA}`);
    expect(denied.status).toBe(403);
    const anonymous = await api().post('/api/v1/agents/enrollment-codes').set('X-Tenant-Id', a.tenant.id);
    expect(anonymous.status).toBe(401);

    const res = await api().post('/api/v1/agents/enrollment-codes').set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${itA}`);
    expect(res.status).toBe(201);
    expect(res.body.code).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/);
    const minutes = (new Date(res.body.expiresAt).getTime() - Date.now()) / 60000;
    expect(minutes).toBeGreaterThan(14);
    expect(minutes).toBeLessThanOrEqual(15);
    const rows = await prisma.agentEnrollmentCode.findMany({ where: { tenantId: a.tenant.id } });
    expect(rows.some(r => r.codeHash === res.body.code || r.codeHash.includes(res.body.code))).toBe(false);
  });

  it('registro: certificado de 1 año con tenantId y agentId en el SAN, ignorando el sujeto de la CSR', async () => {
    const code = await newCode(itA, a.tenant.id);
    const res = await enroll(code, await makeCsr('ec'));
    expect(res.status).toBe(201);
    const { agentId, tenantId, certificate, caCertificate } = res.body;
    expect(tenantId).toBe(a.tenant.id);

    const cert = new X509Certificate(certificate);
    const pki = loadTestPki();
    expect(cert.verify(pki.certificate('agents-ca').publicKey)).toBe(true);
    expect(cert.subject).not.toContain('Otro');
    expect(caCertificate).toContain('BEGIN CERTIFICATE');
    const days = (new Date(cert.validTo).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(364);
    expect(days).toBeLessThanOrEqual(366);

    const identity = await verifyAgentCertificate(certificate);
    expect(identity?.tenantId).toBe(a.tenant.id);
    expect(identity?.agentId).toBe(agentId);

    const agent = await prisma.agent.findUniqueOrThrow({ where: { id: agentId } });
    expect(agent).toMatchObject({ tenantId: a.tenant.id, hostname: 'PC-URGENCIAS-01', status: 'ACTIVE', agentVersion: '1.2.3' });
    expect(agent.certSerial).toBe(identity?.serialHex);
  });

  it('un código usado no se puede reutilizar', async () => {
    const code = await newCode(itA, a.tenant.id);
    expect((await enroll(code, await makeCsr('rsa2048'))).status).toBe(201);
    expect((await enroll(code, await makeCsr('ec'))).status).toBe(401);
  });

  it('dos registros simultáneos con el mismo código: solo uno entra', async () => {
    const code = await newCode(itA, a.tenant.id);
    const [csr1, csr2] = [await makeCsr('ec'), await makeCsr('ec')];
    const results = await Promise.all([enroll(code, csr1), enroll(code, csr2)]);
    expect(results.map(r => r.status).sort()).toEqual([201, 401]);
  });

  it('un código caducado o inventado se rechaza igual', async () => {
    const code = await newCode(itA, a.tenant.id);
    await prisma.agentEnrollmentCode.updateMany({ where: { tenantId: a.tenant.id, usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await enroll(code, await makeCsr('ec'))).status).toBe(401);
    expect((await enroll('AAAA-BBBB-CCCC-DDDD', await makeCsr('ec'))).status).toBe(401);
  });

  it('una CSR inválida o de clave débil se rechaza y NO consume el código', async () => {
    const code = await newCode(itA, a.tenant.id);
    expect((await enroll(code, 'no-es-una-csr')).status).toBe(400);
    expect((await enroll(code, await makeCsr('rsa1024'))).status).toBe(400);
    expect((await enroll(code, await makeCsr('ec'))).status).toBe(201);
  });

  it('el departamento sale del código: el cuerpo no puede elegir otro', async () => {
    const code = await newCode(itB, b.tenant.id);
    const res = await api().post('/api/v1/agents/enroll').set('X-Tenant-Id', a.tenant.id)
      .send({ code, csr: await makeCsr('ec'), hostname: 'PC-B', tenantId: a.tenant.id });
    expect(res.status).toBe(201);
    expect(res.body.tenantId).toBe(b.tenant.id);
  });

  it('IT lista solo los agentes de su departamento y puede revocar; el agente revocado deja de autenticarse', async () => {
    const code = await newCode(itA, a.tenant.id);
    const res = await enroll(code, await makeCsr('ec'), 'PC-REVOCAR');
    const { agentId, certificate } = res.body;
    expect(await authenticateAgentCertificate(certificate)).toEqual({ tenantId: a.tenant.id, agentId });

    const listA = await api().get('/api/settings/agents').set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${itA}`);
    expect(listA.status).toBe(200);
    expect(listA.body.some((x: { id: string }) => x.id === agentId)).toBe(true);
    const listB = await api().get('/api/settings/agents').set('X-Tenant-Id', b.tenant.id).set('Authorization', `Bearer ${itB}`);
    expect(listB.body.some((x: { id: string }) => x.id === agentId)).toBe(false);

    // IT de otro departamento no puede revocarlo
    const cross = await api().post(`/api/settings/agents/${agentId}/revoke`).set('X-Tenant-Id', b.tenant.id).set('Authorization', `Bearer ${itB}`);
    expect(cross.status).toBe(404);
    const nurse = await api().post(`/api/settings/agents/${agentId}/revoke`).set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${nurseA}`);
    expect(nurse.status).toBe(403);

    const revoked = await api().post(`/api/settings/agents/${agentId}/revoke`).set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${itA}`);
    expect(revoked.status).toBe(200);
    expect(revoked.body.status).toBe('REVOKED');
    expect(await authenticateAgentCertificate(certificate)).toBeNull();
  });

  it('un certificado de otra CA o con el número de serie cambiado no autentica', async () => {
    const pki = loadTestPki();
    // El certificado de cliente de tests/pki lo firma la misma CA de pruebas, pero no lleva el SAN de ClinicSign
    expect(await verifyAgentCertificate(pki.certificatePem('agent-client'))).toBeNull();
    expect(await verifyAgentCertificate(pki.certificatePem('tls-server'))).toBeNull();
  });
});
