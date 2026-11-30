import '../test-db';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { removeTestDb } from '../test-db';
import { api, deviceTokenFor, makeTenant, makeUser, prisma, sessionFor, logged, jsonOf } from '../helpers';
import appPrisma from '../../lib/prisma';
import { checkLicenseNow, evaluateLicense, getLicenseStatus, isLicenseReadOnly, setLicenseStatusForTests, startLicenseMonitor } from '../../services/license.service';
import { logger } from '../../lib/logger';
import type { Test } from 'supertest';

// Motor inaccesible y rápido de descartar (conexión rechazada)
process.env.PYTHON_ENGINE_URL = 'http://127.0.0.1:9';

afterAll(async () => {
  setLicenseStatusForTests({ valid: true });
  await prisma.$disconnect(); removeTestDb();
});

describe('B1 · /api/health', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let it_: string; let nurse: string;

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'IT', { operatorId: 'IT-B1', pin: '1357' });
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-B1', pin: '2468' });
    it_ = await sessionFor(t.tenant, t.password, 'IT-B1', '1357');
    nurse = await sessionFor(t.tenant, t.password, 'ENF-B1', '2468');
  });

  it('el público solo recibe { status } (sin BD, motor, licencia ni versiones); motor caído → 207 degradado', async () => {
    const res = await api().get('/api/health');
    expect(res.status).toBe(207);                    // < 500: el healthcheck de Docker sigue considerándolo sano
    expect(res.body).toEqual({ status: 'degraded' });
  });

  it('todo bien → 200 { status: "ok" }', async () => {
    const real = global.fetch;
    const spy = jest.spyOn(global, 'fetch').mockImplementation((url: string | URL | Request, init?: RequestInit) =>
      String(url).startsWith('http://127.0.0.1:9') ? Promise.resolve(new Response(JSON.stringify({ status: 'ok', pdf_library: 'pypdf 7.2.0 + reportlab 5.1.2' }))) : real(url, init));
    try {
      const res = await api().get('/api/health');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ok' });
      const details = await api().get('/api/health/details').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${it_}`);
      expect(details.body.versions.pythonEngine).toBe('pypdf 7.2.0 + reportlab 5.1.2');
    } finally {
      spy.mockRestore();
    }
  });

  it('ADR-0008: la versión del motor sale de pdf_library; el campo pymupdf_version de motores anteriores ya no se lee', async () => {
    const real = global.fetch;
    const spy = jest.spyOn(global, 'fetch').mockImplementation((url: string | URL | Request, init?: RequestInit) =>
      String(url).startsWith('http://127.0.0.1:9') ? Promise.resolve(new Response(JSON.stringify({ status: 'ok', pymupdf_version: '1.24' }))) : real(url, init));
    try {
      const details = await api().get('/api/health/details').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${it_}`);
      expect(details.body.versions.pythonEngine).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it('AUDITORIA SEC-9: motor con el certificado de pruebas → 207 degradado y el detalle lo indica, con los documentos afectados del departamento', async () => {
    const other = await makeTenant();
    const mark = (tenantId: string, testCertificate: boolean) => prisma.document.create({
      data: { tenantId, originPc: 'PC-B1', filename: 'x.pdf', status: 'COMPLETED', sealJson: jsonOf({ certificate: { subject: 's', issuer: 'i', testCertificate }, timestamp: 'DISABLED' }) },
    });
    await mark(t.tenant.id, true);
    await mark(t.tenant.id, false);
    await mark(other.tenant.id, true);                // de otro departamento: no cuenta

    const real = global.fetch;
    const engine = (devCert: boolean) => jest.spyOn(global, 'fetch').mockImplementation((url: string | URL | Request, init?: RequestInit) =>
      String(url).startsWith('http://127.0.0.1:9') ? Promise.resolve(new Response(JSON.stringify({ status: 'ok', pdf_library: 'pypdf 7.2.0 + reportlab 5.1.2', dev_cert: devCert }))) : real(url, init));
    const details = () => api().get('/api/health/details').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${it_}`);

    let spy = engine(true);
    try {
      const pub = await api().get('/api/health');
      expect(pub.status).toBe(207);
      expect(pub.body).toEqual({ status: 'degraded' });          // el público no sabe por qué
      const res = await details();
      expect(res.status).toBe(207);
      expect(res.body.sealing).toEqual({ testCertificate: true, testCertificateDocuments: 1, testCertificateDocumentsTotal: 1, acknowledgedAt: null,
        // ADR-0017: el motor simulado no informa de tsa_env y no hay TSA en la pantalla: no se sabe
        tsa: { configured: null, source: null, documentsWithoutTimestamp: 0 } });
    } finally {
      spy.mockRestore();
    }

    // Con un certificado real el servicio vuelve a estar bien, pero los documentos ya sellados siguen contándose
    spy = engine(false);
    try {
      expect((await api().get('/api/health')).status).toBe(200);
      expect((await details()).body.sealing).toEqual({ testCertificate: false, testCertificateDocuments: 1, testCertificateDocumentsTotal: 1, acknowledgedAt: null,
        // ADR-0017: el motor simulado no informa de tsa_env y no hay TSA en la pantalla: no se sabe
        tsa: { configured: null, source: null, documentsWithoutTimestamp: 0 } });

      // SEC-9 (decisión 2026-11-28): IT da por revisados esos documentos; queda en la auditoría
      const ack = () => api().post('/api/health/test-certificate/ack').set('X-Tenant-Id', t.tenant.id);
      expect((await ack().set('Authorization', `Bearer ${nurse}`)).status).toBe(403);
      const done = await ack().set('Authorization', `Bearer ${it_}`);
      expect(done.status).toBe(200);
      expect(done.body.sealing).toMatchObject({ testCertificate: false, testCertificateDocuments: 0, testCertificateDocumentsTotal: 1 });
      expect(typeof done.body.sealing.acknowledgedAt).toBe('string');
      const logged = await prisma.auditLog.findFirst({ where: { tenantId: t.tenant.id, eventType: 'TEST_CERTIFICATE_ACKNOWLEDGED' } });
      expect(logged?.description).toContain('1 documento');

      // Un documento sellado con el certificado de pruebas DESPUÉS del reconocimiento vuelve a avisar
      await new Promise(r => setTimeout(r, 5));
      await prisma.document.create({
        data: { tenantId: t.tenant.id, originPc: 'PC-B1', filename: 'y.pdf', status: 'COMPLETED', signedAt: new Date(),
          sealJson: jsonOf({ certificate: { subject: 's', issuer: 'i', testCertificate: true }, timestamp: 'DISABLED' }) },
      });
      expect((await details()).body.sealing).toMatchObject({ testCertificateDocuments: 1, testCertificateDocumentsTotal: 2 });
    } finally {
      spy.mockRestore();
    }
  });

  it('SEC-9: con el motor sellando con el certificado de pruebas, reconocer no quita ese estado', async () => {
    const real = global.fetch;
    const spy = jest.spyOn(global, 'fetch').mockImplementation((url: string | URL | Request, init?: RequestInit) =>
      String(url).startsWith('http://127.0.0.1:9') ? Promise.resolve(new Response(JSON.stringify({ status: 'ok', pdf_library: 'pypdf 7.2.0 + reportlab 5.1.2', dev_cert: true }))) : real(url, init));
    try {
      const done = await api().post('/api/health/test-certificate/ack').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${it_}`);
      expect(done.status).toBe(200);
      expect(done.body.sealing.testCertificate).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('el detalle exige sesión de IT del departamento', async () => {
    expect((await api().get('/api/health/details')).status).toBe(401);                                                   // sin departamento
    expect((await api().get('/api/health/details').set('X-Tenant-Id', t.tenant.id)).status).toBe(401);                   // sin sesión
    const device = await deviceTokenFor(t.tenant.slug, t.password);
    expect((await api().get('/api/health/details').set('X-Tenant-Id', t.tenant.id).set('X-Device-Token', device)).status).toBe(401);
    expect((await api().get('/api/health/details').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`)).status).toBe(403);

    const res = await api().get('/api/health/details').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${it_}`);
    expect(res.status).toBe(207);
    expect(res.body.status).toBe('degraded');
    expect(res.body.services).toEqual({ database: 'up', pythonEngine: 'down', license: 'valid' });
    expect(res.body.versions).toEqual(expect.objectContaining({ backend: expect.any(String), node: process.version }));
    expect(res.body.license.readOnly).toBe(false);
  });

  it('sin base de datos → 503 (el healthcheck de Docker lo detecta) y sin texto del error', async () => {
    const spy = jest.spyOn(appPrisma, '$queryRaw').mockRejectedValue(new Error("P1001: Can't reach database server at `db:5432`"));
    const errSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
    try {
      const res = await api().get('/api/health');
      expect(res.status).toBe(503);
      expect(res.body).toEqual({ status: 'degraded' });
    } finally {
      spy.mockRestore(); errSpy.mockRestore();
    }
  });
});

describe('B2 · licencia', () => {
  let dir: string;
  let publicKeyPath: string;
  let privateKey: crypto.KeyObject;
  const prevDocker = process.env.IS_DOCKER;

  const writeLicense = (name: string, data: Record<string, unknown>) => {
    const licensePath = path.join(dir, name);
    fs.writeFileSync(licensePath, JSON.stringify(data));
    return licensePath;
  };
  const signed = (expirationDate: string) => {
    const payload = { machineId: 'docker', expirationDate };
    const signature = crypto.sign('sha256', Buffer.from(JSON.stringify(payload)), privateKey).toString('base64');
    return { ...payload, signature };
  };

  beforeAll(() => {
    process.env.IS_DOCKER = 'true';   // sin hardware binding
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b2-license-'));
    const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    privateKey = pair.privateKey;
    publicKeyPath = path.join(dir, 'public_key.pem');
    fs.writeFileSync(publicKeyPath, pair.publicKey.export({ type: 'spki', format: 'pem' }));
  });
  afterAll(() => {
    process.env.IS_DOCKER = prevDocker;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  afterEach(() => setLicenseStatusForTests({ valid: true }));

  it('AUDITORIA CI-1: LICENSE_PUBLIC_KEY_PATH (licencia efímera del CI) vale fuera de producción y se ignora en producción', async () => {
    const prev = { key: process.env.LICENSE_PUBLIC_KEY_PATH, env: process.env.NODE_ENV };
    // Igual que el job E2E: licencia firmada con una clave de usar y tirar, sin indicar la clave pública
    const licensePath = writeLicense('ci.key', signed(new Date(Date.now() + 86400000).toISOString()));
    try {
      process.env.LICENSE_PUBLIC_KEY_PATH = publicKeyPath;
      process.env.NODE_ENV = 'test';
      expect(await evaluateLicense({ licensePath })).toMatchObject({ valid: true });
      process.env.NODE_ENV = 'production';
      expect((await evaluateLicense({ licensePath })).reason).toMatch(/manipulada/); // se usa la clave del producto
    } finally {
      if (prev.key === undefined) delete process.env.LICENSE_PUBLIC_KEY_PATH; else process.env.LICENSE_PUBLIC_KEY_PATH = prev.key;
      process.env.NODE_ENV = prev.env;
    }
  });

  it('evaluateLicense: válida, caducada, manipulada, ausente o corrupta — sin terminar el proceso', async () => {
    const exit = jest.spyOn(process, 'exit').mockImplementation((() => { throw new Error('process.exit'); }) as never);
    try {
      const future = new Date(Date.now() + 365 * 86400000).toISOString();
      expect(await evaluateLicense({ publicKeyPath, licensePath: writeLicense('ok.key', signed(future)) })).toMatchObject({ valid: true });
      expect((await evaluateLicense({ publicKeyPath, licensePath: writeLicense('old.key', signed('2020-01-01T00:00:00Z')) })).reason).toMatch(/expirado/);
      expect((await evaluateLicense({ publicKeyPath, licensePath: writeLicense('bad.key', { ...signed(future), expirationDate: '2099-01-01' }) })).reason).toMatch(/manipulada/);
      expect((await evaluateLicense({ publicKeyPath, licensePath: path.join(dir, 'no-existe.key') })).valid).toBe(false);
      fs.writeFileSync(path.join(dir, 'corrupt.key'), '{no es json');
      expect((await evaluateLicense({ publicKeyPath, licensePath: path.join(dir, 'corrupt.key') })).reason).toMatch(/corrupto/);
      expect(exit).not.toHaveBeenCalled();
    } finally {
      exit.mockRestore();
    }
  });

  it('la comprobación periódica pasa a solo lectura cuando la licencia deja de valer y vuelve al renovarse', async () => {
    jest.useFakeTimers();
    const errSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
    let valid = true;
    const check = jest.fn(async () => (valid ? { valid: true, expirationDate: '2099-01-01T00:00:00Z' } : { valid: false, reason: 'La licencia del software ha expirado.' }));
    const timer = startLicenseMonitor(60_000, check);
    try {
      await jest.advanceTimersByTimeAsync(60_000);
      expect(isLicenseReadOnly()).toBe(false);

      valid = false;
      await jest.advanceTimersByTimeAsync(60_000);
      expect(isLicenseReadOnly()).toBe(true);
      expect(logged(errSpy)).toMatch(/SOLO LECTURA/);

      valid = true;
      await jest.advanceTimersByTimeAsync(60_000);
      expect(isLicenseReadOnly()).toBe(false);
      expect(check).toHaveBeenCalledTimes(3);
    } finally {
      clearInterval(timer);
      jest.useRealTimers();
      errSpy.mockRestore();
    }
  });

  it('un error al comprobar cuenta como no válida (no tumba el servidor)', async () => {
    const errSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
    await checkLicenseNow(async () => { throw new Error('EACCES'); });
    expect(getLicenseStatus().valid).toBe(false);
    errSpy.mockRestore();
  });

  describe('modo solo lectura en la API', () => {
    let t: Awaited<ReturnType<typeof makeTenant>>;
    let it_: string;
    beforeAll(async () => {
      t = await makeTenant();
      await makeUser(t.tenant.id, 'IT', { operatorId: 'IT-B2', pin: '1122' });
      it_ = await sessionFor(t.tenant, t.password, 'IT-B2', '1122');
    });
    const asIt = (req: Test) => req.set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${it_}`);

    it('rechaza escrituras con 503 LICENSE_READ_ONLY, sigue sirviendo lecturas y login, y avisa en una cabecera', async () => {
      setLicenseStatusForTests({ valid: false, reason: 'caducada' });

      const write = await asIt(api().post('/api/users')).send({ operatorId: 'NUEVO', name: 'N', category: 'nurse', pin: '1234' });
      expect(write.status).toBe(503);
      expect(write.body.code).toBe('LICENSE_READ_ONLY');
      expect(await prisma.user.count({ where: { tenantId: t.tenant.id, operatorId: 'NUEVO' } })).toBe(0);
      expect((await asIt(api().post('/api/documents/x/sign')).send({})).body.code).toBe('LICENSE_READ_ONLY');
      expect((await asIt(api().delete('/api/documents/x'))).status).toBe(503);

      const read = await asIt(api().get('/api/documents'));
      expect(read.status).toBe(200);
      expect(read.headers['x-license-status']).toBe('invalid');

      expect((await api().post('/api/tenants/login').send({ slug: t.tenant.slug, password: t.password })).status).toBe(200);
      expect((await api().get('/api/health')).body).toEqual({ status: 'degraded' });
      const details = await asIt(api().get('/api/health/details'));
      expect(details.body.services.license).toBe('invalid');
      expect(details.body.license.readOnly).toBe(true);
    });

    it('con la licencia válida las escrituras funcionan', async () => {
      const write = await asIt(api().post('/api/users')).send({ operatorId: 'OTRO', name: 'N', category: 'nurse', pin: '1234' });
      expect(write.status).toBe(201);
    });
  });
});
