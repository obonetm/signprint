import '../test-db';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as x509 from '@peculiar/x509';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, prisma, sessionFor } from '../helpers';

/** T-05.5a: GET /api/v1/agents/manifest (solo con certificado de agente) sirve el manifiesto firmado en la publicación. */
describe('T-05.5a · manifiesto de actualización', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let certHeaders: Record<string, string>;
  let dir: string;
  const saved = process.env.AGENT_DOWNLOADS_DIR;
  const payload = JSON.stringify({ version: '1.2.0', url: '/downloads/windows-agent.exe', sha256: 'a'.repeat(64), size: 1234, critical: false });
  const good = { payload, signature: crypto.randomBytes(64).toString('base64') };

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'IT', { operatorId: 'IT-1', pin: '1111' });
    const it = await sessionFor(t.tenant, t.password, 'IT-1', '1111');
    const alg = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
    const keys = await crypto.webcrypto.subtle.generateKey(alg, true, ['sign', 'verify']) as crypto.webcrypto.CryptoKeyPair;
    const csr = await x509.Pkcs10CertificateRequestGenerator.create({ name: 'CN=x', keys, signingAlgorithm: alg }, crypto.webcrypto as never);
    const code = (await api().post('/api/v1/agents/enrollment-codes').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${it}`)).body.code;
    const enrolled = await api().post('/api/v1/agents/enroll').send({ code, csr: csr.toString('pem'), hostname: 'PC-M' });
    certHeaders = { 'X-Client-Verify': 'SUCCESS', 'X-Client-Cert': encodeURIComponent(enrolled.body.certificate) };
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-'));
    process.env.AGENT_DOWNLOADS_DIR = dir;
  });

  afterAll(async () => {
    if (saved === undefined) delete process.env.AGENT_DOWNLOADS_DIR; else process.env.AGENT_DOWNLOADS_DIR = saved;
    fs.rmSync(dir, { recursive: true, force: true });
    await prisma.$disconnect();
    removeTestDb();
  });

  it('sin certificado de agente: 401', async () => {
    fs.writeFileSync(path.join(dir, 'agent-manifest.json'), JSON.stringify(good));
    expect((await api().get('/api/v1/agents/manifest')).status).toBe(401);
  });

  it('sin manifiesto publicado: 404', async () => {
    fs.rmSync(path.join(dir, 'agent-manifest.json'), { force: true });
    expect((await api().get('/api/v1/agents/manifest').set(certHeaders)).status).toBe(404);
  });

  it('devuelve el manifiesto publicado tal cual, sin caché', async () => {
    fs.writeFileSync(path.join(dir, 'agent-manifest.json'), JSON.stringify(good));
    const res = await api().get('/api/v1/agents/manifest').set(certHeaders);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(good);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('un archivo corrupto o con campos fuera de formato responde 500 sin servirlo', async () => {
    for (const content of ['no es json', JSON.stringify({ payload: JSON.stringify({ version: '1.2', url: 'http://x', sha256: 'z', size: 1 }), signature: 'AAAA' })]) {
      fs.writeFileSync(path.join(dir, 'agent-manifest.json'), content);
      expect((await api().get('/api/v1/agents/manifest').set(certHeaders)).status).toBe(500);
    }
  });
});