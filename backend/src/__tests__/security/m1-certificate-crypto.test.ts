import os from 'os';
import '../test-db';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { removeTestDb } from '../test-db';
import bcrypt from 'bcryptjs';
import { api, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { CryptoError, decryptString, encryptString, isV2Ciphertext } from '../../utils/crypto';
import { settingContext } from '../../services/settings-security';
import { TsaService } from '../../services/tsa.service';
import { MAX_CERTIFICATE_BYTES } from '../../routes/certificate.routes';
import { SEAL_CERTIFICATE_SETTING_KEY, sealCertificateForEngine } from '../../services/seal-certificate.service';
import { DEFAULT_TENANT_SLUG } from '../../constants';

/** Cifrado AES-CBC del formato anterior a M1, tal como lo escribía el código antiguo. */
const legacyCbc = (plain: string, secret = process.env.CRYPTO_SECRET!, iv = crypto.randomBytes(16)) => {
  const c = crypto.createCipheriv('aes-256-cbc', crypto.createHash('sha256').update(secret).digest(), iv);
  return `${iv.toString('hex')}:${c.update(plain, 'utf8', 'hex')}${c.final('hex')}`;
};

const INFO = { subject: 'Common Name: Hospital', issuer: 'Common Name: Hospital', not_before: '2026-01-01T00:00:00+00:00', not_after: '2027-06-01T00:00:00+00:00', days_remaining: 217, self_signed: true };
const engineResponse = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const P12 = Buffer.concat([Buffer.from([0x30, 0x82]), crypto.randomBytes(2000)]);   // empieza por SEQUENCE DER

afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

/** Regresión de M1: cifrado débil de la contraseña del P12 y subida de certificados sin validar ni limitar. */
describe('M1 · cifrado AES-GCM', () => {
  const SECRET = process.env.CRYPTO_SECRET!;
  afterEach(() => { process.env.CRYPTO_SECRET = SECRET; });

  it('ida y vuelta con y sin contexto', () => {
    expect(decryptString(encryptString('p12-secreta'))).toBe('p12-secreta');
    expect(decryptString(encryptString('ñandú 🔑 con acentos', 'ctx'), 'ctx')).toBe('ñandú 🔑 con acentos');
  });

  it('formato v2, no contiene el texto en claro y cada cifrado es distinto (sal e IV aleatorios)', () => {
    const a = encryptString('misma-clave', 'c');
    const b = encryptString('misma-clave', 'c');
    expect(a.startsWith('v2.')).toBe(true);
    expect(isV2Ciphertext(a)).toBe(true);
    expect(a).not.toBe(b);
    expect(Buffer.from(a.slice(3), 'base64url').toString('latin1')).not.toContain('misma-clave');
  });

  it('un dato manipulado se detecta (antes CBC lo descifraba a basura o lo dejaba pasar)', () => {
    const token = encryptString('secreto', 'c');
    const raw = Buffer.from(token.slice(3), 'base64url');
    for (const pos of [0, 16, 28, raw.length - 1]) {          // sal, IV, etiqueta, texto cifrado
      const tampered = Buffer.from(raw); tampered[pos] ^= 0x01;
      expect(() => decryptString('v2.' + tampered.toString('base64url'), 'c')).toThrow(CryptoError);
    }
    expect(() => decryptString('v2.' + raw.subarray(0, 20).toString('base64url'), 'c')).toThrow(CryptoError);   // truncado
  });

  it('el contexto está autenticado: un valor cifrado para un ajuste/departamento no sirve en otro', () => {
    const token = encryptString('clave', settingContext('p12_password', 'tenant-A'));
    expect(decryptString(token, settingContext('p12_password', 'tenant-A'))).toBe('clave');
    expect(() => decryptString(token, settingContext('p12_password', 'tenant-B'))).toThrow(CryptoError);
    expect(() => decryptString(token, settingContext('smtp_pass', 'tenant-A'))).toThrow(CryptoError);
    expect(() => decryptString(token)).toThrow(CryptoError);
  });

  it('con otra CRYPTO_SECRET no descifra', () => {
    const token = encryptString('clave', 'c');
    process.env.CRYPTO_SECRET = 'otro-secreto-distinto-' + 'z'.repeat(20);
    expect(() => decryptString(token, 'c')).toThrow(CryptoError);
  });

  it('NUNCA devuelve el texto de entrada cuando no puede descifrar', () => {
    for (const bad of ['zz:yy', 'basura', '', 'v2.', 'v2.@@@', 'abcd1234:ffff']) {
      expect(() => decryptString(bad)).toThrow(CryptoError);
    }
  });

  it('exige un CRYPTO_SECRET definido y de longitud razonable', () => {
    process.env.CRYPTO_SECRET = 'corto';
    expect(() => encryptString('x')).toThrow(/demasiado corto/);
    delete process.env.CRYPTO_SECRET;
    expect(() => encryptString('x')).toThrow(/CRYPTO_SECRET/);
  });

  it('el formato antiguo (AES-CBC sin autenticar) ya no se acepta: nunca hubo datos que migrar', () => {
    expect(() => decryptString(legacyCbc('clave-antigua'))).toThrow(CryptoError);
    expect(() => decryptString(legacyCbc('clave-antigua'))).toThrow(/formato cifrado reconocido/);
  });
});

/** Fila guardada del certificado del hospital (InstallationSetting, ADR-0018). */
const storedRow = () => prisma.installationSetting.findUnique({ where: { key: SEAL_CERTIFICATE_SETTING_KEY } });

async function superAdminToken(): Promise<string> {
  const admin = await prisma.superAdmin.create({ data: { username: `sa-m1-${Date.now()}-${Math.random()}`, name: 'SA M1', password: await bcrypt.hash('clave-del-superadmin', 4) } });
  const token = (await api().post('/api/superadmin/login').send({ username: admin.username, password: 'clave-del-superadmin' })).body.token;
  expect(token).toBeTruthy();
  return token;
}

describe('M1 · subida del certificado de sello del hospital (SuperAdmin, ADR-0018)', () => {
  let a: Awaited<ReturnType<typeof makeTenant>>;
  let saToken: string; let itA: string;
  let fetchSpy: jest.SpyInstance;
  const certsDir = path.join(process.cwd(), 'uploads', 'certs');
  const certsBefore = fs.existsSync(certsDir) ? fs.readdirSync(certsDir) : [];
  const tmpDir = path.join(process.cwd(), 'uploads', 'tmp');
  const tmpBefore = fs.existsSync(tmpDir) ? fs.readdirSync(tmpDir) : [];

  const engineCalls = () => fetchSpy.mock.calls.filter(([url]) => String(url).includes('/api/pdf/validate-cert'));
  const mockEngine = (res: () => Response | Promise<Response>) => {
    const real = global.fetch;
    fetchSpy.mockImplementation((url: string | URL | Request, init?: RequestInit) => (String(url).includes('/api/pdf/validate-cert') ? Promise.resolve(res()) : real(url, init)));
  };
  const upload = (token: string | null, opts: { file?: Buffer | null; name?: string; password?: string | null } = {}) => {
    const req = api().post('/api/superadmin/seal-certificate');
    if (token) req.set('Authorization', `Bearer ${token}`);
    if (opts.password !== null) req.field('password', opts.password ?? 'clave-p12');
    if (opts.file !== null) req.attach('certificate', opts.file ?? P12, { filename: opts.name ?? 'cert.p12', contentType: 'application/x-pkcs12' });
    return req;
  };

  beforeAll(async () => {
    // La auditoría global (CERTIFICATE_UPLOADED) va al departamento por defecto
    if (!(await prisma.tenant.findUnique({ where: { slug: DEFAULT_TENANT_SLUG } }))) await makeTenant({ slug: DEFAULT_TENANT_SLUG });
    a = await makeTenant();
    await makeUser(a.tenant.id, 'IT', { operatorId: 'A-IT', pin: '1111' });
    itA = await sessionFor(a.tenant, a.password, 'A-IT', '1111');
    saToken = await superAdminToken();
  });
  beforeEach(() => { fetchSpy = jest.spyOn(global, 'fetch'); process.env.ENGINE_API_KEY = 'k'.repeat(40); });
  afterEach(async () => {
    fetchSpy.mockRestore();
    await prisma.installationSetting.deleteMany({ where: { key: SEAL_CERTIFICATE_SETTING_KEY } });
  });
  afterAll(() => { delete process.env.ENGINE_API_KEY; });

  it('certificado válido: se guarda cifrado en la base de datos (archivo y contraseña), nunca en disco', async () => {
    mockEngine(() => engineResponse(200, INFO));
    const res = await upload(saToken, { password: 'mi-clave-p12' });

    expect(res.status).toBe(200);
    expect(res.body.certificate).toMatchObject({ configured: true, subject: INFO.subject, issuer: INFO.issuer, notAfter: '2027-06-01T00:00:00.000Z' });
    expect(JSON.stringify(res.body)).not.toContain('mi-clave-p12');

    const row = (await storedRow())!;
    expect(row.value).not.toContain('mi-clave-p12');
    expect(row.value).not.toContain(P12.toString('base64').slice(0, 40));
    expect(JSON.parse(row.value)).toMatchObject({ p12: expect.stringMatching(/^v2\./), password: expect.stringMatching(/^v2\./) });
    expect(await sealCertificateForEngine()).toEqual({ p12: P12, password: 'mi-clave-p12' });

    expect(fs.existsSync(certsDir) ? fs.readdirSync(certsDir) : []).toEqual(certsBefore);   // nada en uploads/certs
    expect(fs.existsSync(tmpDir) ? fs.readdirSync(tmpDir) : []).toEqual(tmpBefore);         // ni temporales de multer

    // el motor recibió el archivo, la contraseña y la clave de acceso
    const [, init] = engineCalls()[0];
    expect((init.body as FormData).get('cert_pass')).toBe('mi-clave-p12');
    expect(init.headers['X-Engine-Key']).toBe('k'.repeat(40));

    // queda en la auditoría global, sin la contraseña
    const audit = await prisma.auditLog.findFirst({ where: { eventType: 'CERTIFICATE_UPLOADED' }, orderBy: { timestamp: 'desc' } });
    expect(audit?.description).toContain(INFO.subject);
    expect(audit?.operatorId).toMatch(/^SUPERADMIN:/);
    expect(JSON.stringify(audit)).not.toContain('mi-clave-p12');
  });

  it('IT y SuperAdmin ven el estado (sin secretos); IT no puede subirlo', async () => {
    mockEngine(() => engineResponse(200, INFO));
    expect((await api().get('/api/certificate').set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${itA}`)).body).toMatchObject({ configured: false });
    await upload(saToken, { password: 'clave-secreta' });

    const it = await api().get('/api/certificate').set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${itA}`);
    const sa = await api().get('/api/superadmin/seal-certificate').set('Authorization', `Bearer ${saToken}`);
    for (const res of [it, sa]) {
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ configured: true, subject: INFO.subject, notAfter: '2027-06-01T00:00:00.000Z' });
      expect(JSON.stringify(res.body)).not.toMatch(/clave-secreta|v2\./);
    }

    // La subida por departamento ya no existe
    const old = await api().post('/api/certificate').set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${itA}`)
      .field('password', 'x').attach('certificate', P12, { filename: 'c.p12' });
    expect(old.status).toBe(404);
  });

  it('si el motor rechaza el certificado NO se guarda nada y se informa del motivo', async () => {
    mockEngine(() => engineResponse(400, { detail: 'Contraseña incorrecta o archivo PKCS#12 inválido.' }));
    const res = await upload(saToken);
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Contraseña incorrecta');
    expect(await storedRow()).toBeNull();
  });

  it.each([
    [422, 'El certificado caducó el 2024-01-01.'],
    [422, 'El certificado no está habilitado para firmar (uso de clave).'],
    [413, 'El certificado es demasiado grande.'],
  ])('motor responde %i (%s): se propaga y no se guarda', async (status, detail) => {
    mockEngine(() => engineResponse(status, { detail }));
    const res = await upload(saToken);
    expect(res.status).toBe(status);
    expect(res.body.error).toBe(detail);
    expect(await storedRow()).toBeNull();
  });

  it('un certificado rechazado no pisa el que ya estaba configurado; uno válido lo sustituye', async () => {
    mockEngine(() => engineResponse(200, INFO));
    await upload(saToken, { password: 'clave-buena' });
    const before = (await storedRow())!.value;

    mockEngine(() => engineResponse(422, { detail: 'El certificado caducó el 2024-01-01.' }));
    expect((await upload(saToken, { file: Buffer.concat([Buffer.from([0x30]), crypto.randomBytes(100)]), password: 'otra' })).status).toBe(422);
    expect((await storedRow())!.value).toBe(before);

    mockEngine(() => engineResponse(200, INFO));
    const second = Buffer.concat([Buffer.from([0x30, 0x82]), crypto.randomBytes(500)]);
    expect((await upload(saToken, { file: second, password: 'segunda' })).status).toBe(200);
    expect(await sealCertificateForEngine()).toEqual({ p12: second, password: 'segunda' });
  });

  it('motor caído → 503 y nada guardado; clave de acceso rechazada por el motor → 502', async () => {
    mockEngine(() => Promise.reject(new Error('ECONNREFUSED')));
    expect((await upload(saToken)).status).toBe(503);
    expect(await storedRow()).toBeNull();
    mockEngine(() => engineResponse(401, { detail: 'Clave del motor no válida o ausente.' }));
    expect((await upload(saToken)).status).toBe(502);
  });

  describe('límites y validaciones previas (el motor ni se entera)', () => {
    beforeEach(() => mockEngine(() => engineResponse(200, INFO)));

    it('archivo mayor que el límite → 413', async () => {
      const big = Buffer.concat([Buffer.from([0x30]), Buffer.alloc(MAX_CERTIFICATE_BYTES + 10)]);
      const res = await upload(saToken, { file: big });
      expect(res.status).toBe(413);
      expect(engineCalls()).toHaveLength(0);
    });

    it('extensión no permitida → 400', async () => {
      expect((await upload(saToken, { name: 'certificado.txt' })).status).toBe(400);
      expect(engineCalls()).toHaveLength(0);
    });

    it('contenido que no es DER (no empieza por 0x30) → 400', async () => {
      const res = await upload(saToken, { file: Buffer.from('%PDF-1.4 esto no es un p12') });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/PKCS#12/);
      expect(engineCalls()).toHaveLength(0);
    });

    it('sin archivo, sin contraseña o con contraseña desmesurada → 400', async () => {
      expect((await upload(saToken, { file: null })).status).toBe(400);
      expect((await upload(saToken, { password: null })).status).toBe(400);
      expect((await upload(saToken, { password: 'x'.repeat(257) })).status).toBe(400);
      expect(engineCalls()).toHaveLength(0);
    });

    it('un archivo con otro nombre de campo se rechaza', async () => {
      const res = await api().post('/api/superadmin/seal-certificate').set('Authorization', `Bearer ${saToken}`)
        .field('password', 'x').attach('otro_campo', P12, { filename: 'c.p12' });
      expect(res.status).toBe(400);
    });

    it('solo SuperAdmin: sin su token es 401 (también con la sesión de IT) y no se llama al motor', async () => {
      expect((await upload(null)).status).toBe(401);
      expect((await upload(itA)).status).toBe(401);
      expect(engineCalls()).toHaveLength(0);
    });
  });
});

describe('M1 · uso del certificado del hospital al firmar', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  const pdf = path.join(os.tmpdir(), `m1-${process.pid}.pdf`);
  let fetchSpy: jest.SpyInstance;
  const sign = () => TsaService.flattenAndSignPdf(pdf, 'f.pdf', 'doc-1', [], t.tenant.id);
  const putStored = (value: object | string) => prisma.installationSetting.create({
    data: { key: SEAL_CERTIFICATE_SETTING_KEY, value: typeof value === 'string' ? value : JSON.stringify(value) },
  });
  const stored = (p12: string, password: string) => ({
    p12, password, subject: 'S', issuer: 'I', notAfter: '2027-01-01T00:00:00.000Z', selfSigned: false, uploadedAt: '2026-11-30T00:00:00.000Z',
  });

  beforeAll(async () => { t = await makeTenant(); fs.writeFileSync(pdf, MINIMAL_PDF); });
  beforeEach(() => {
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(Buffer.from('%PDF firmado'), { status: 200 }));
  });
  afterEach(async () => {
    fetchSpy.mockRestore();
    await prisma.installationSetting.deleteMany({ where: { key: SEAL_CERTIFICATE_SETTING_KEY } });
  });
  afterAll(() => fs.rmSync(pdf, { force: true }));

  it('con certificado del hospital envía al motor el archivo y la contraseña DESCIFRADA, sea cual sea el departamento', async () => {
    await putStored(stored(
      encryptString(P12.toString('base64'), 'installation:seal_certificate:p12'),
      encryptString('la-clave', 'installation:seal_certificate:password'),
    ));
    await sign();
    const form = fetchSpy.mock.calls[0][1].body as FormData;
    expect(form.get('cert_pass')).toBe('la-clave');
    expect(Buffer.from(await (form.get('cert_file') as Blob).arrayBuffer()).equals(P12)).toBe(true);
  });

  it('sin certificado del hospital no adjunta nada (usa el del motor), aunque quede uno antiguo de departamento en disco', async () => {
    const certsDir = path.join(process.cwd(), 'uploads', 'certs');
    fs.mkdirSync(certsDir, { recursive: true });
    const legacy = path.join(certsDir, `${t.tenant.id}.p12`);
    fs.writeFileSync(legacy, P12);
    try {
      await sign();
      const form = fetchSpy.mock.calls[0][1].body as FormData;
      expect(form.get('cert_file')).toBeNull();
      expect(form.get('cert_pass')).toBeNull();
    } finally {
      fs.rmSync(legacy, { force: true });
    }
  });

  it('contraseña ilegible (manipulada, de otro contexto o CRYPTO_SECRET distinto) → 422 con instrucciones, sin llamar al motor', async () => {
    await putStored(stored(
      encryptString(P12.toString('base64'), 'installation:seal_certificate:p12'),
      encryptString('x', settingContext('p12_password', 'otro-departamento')),
    ));
    await expect(sign()).rejects.toMatchObject({ statusCode: 422, message: expect.stringContaining('no se puede descifrar') });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('una contraseña en el formato antiguo (AES-CBC) no se descifra: 422 y no se llama al motor', async () => {
    await putStored(stored(encryptString(P12.toString('base64'), 'installation:seal_certificate:p12'), legacyCbc('clave-vieja')));
    await expect(sign()).rejects.toMatchObject({ statusCode: 422 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('un certificado guardado dañado → 422; NO se cae en silencio al certificado del motor', async () => {
    await putStored('{"no":"es un certificado"}');
    await expect(sign()).rejects.toMatchObject({ statusCode: 422, message: expect.stringContaining('dañado') });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
