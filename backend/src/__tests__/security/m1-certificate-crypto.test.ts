import os from 'os';
import '../test-db';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import appPrisma from '../../lib/prisma';
import { CryptoError, decryptString, encryptString, isLegacyCiphertext, isV2Ciphertext } from '../../utils/crypto';
import { settingContext } from '../../services/settings-security';
import { upgradeLegacyCiphertexts } from '../../bootstrap/upgrade-ciphertexts';
import { TsaService } from '../../services/tsa.service';
import { MAX_CERTIFICATE_BYTES } from '../../routes/certificate.routes';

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

  it('el formato antiguo (AES-CBC) todavía se puede LEER para migrarlo, pero nunca se escribe', () => {
    const old = legacyCbc('clave-antigua');
    expect(isLegacyCiphertext(old)).toBe(true);
    expect(decryptString(old)).toBe('clave-antigua');
    expect(isLegacyCiphertext(encryptString('x'))).toBe(false);
    // CBC no autentica: con otra clave, el relleno PKCS#7 sale válido por azar ~1 de cada 256 veces. Con un IV
    // aleatorio este caso fallaba de forma intermitente; con un IV fijo el resultado es determinista.
    const fixedIv = Buffer.alloc(16, 7);
    expect(() => decryptString(legacyCbc('x', 'otro-secreto-' + 'q'.repeat(20), fixedIv))).toThrow(CryptoError);
  });
});

describe('M1 · migración de secretos antiguos', () => {
  it('migra p12_password (CBC), smtp_pass (enc1: y en claro); deja intactos los ya migrados y los ilegibles; es idempotente', async () => {
    const [t1, t2, t3, t4] = await Promise.all([makeTenant(), makeTenant(), makeTenant(), makeTenant()]);
    const put = (tenantId: string, key: string, value: string) => prisma.setting.create({ data: { tenantId, key, value } });
    const unreadable = legacyCbc('perdida', 'otro-secreto-' + 'q'.repeat(20));
    const alreadyV2 = encryptString('ya-migrada', settingContext('smtp_pass', t4.tenant.id));

    await put(t1.tenant.id, 'p12_password', legacyCbc('p12-uno'));
    await put(t1.tenant.id, 'smtp_pass', 'enc1:' + legacyCbc('smtp-uno'));
    await put(t2.tenant.id, 'smtp_pass', 'smtp-en-claro');
    await put(t3.tenant.id, 'p12_password', unreadable);
    await put(t4.tenant.id, 'smtp_pass', alreadyV2);

    const quiet = { log: jest.fn(), warn: jest.fn() };
    const first = await upgradeLegacyCiphertexts(appPrisma, quiet);
    expect(first).toEqual({ upgraded: 3, failed: 1 });
    expect(quiet.warn).toHaveBeenCalledWith(expect.stringContaining(t3.tenant.id));

    const get = async (tenantId: string, key: string) => (await prisma.setting.findUniqueOrThrow({ where: { tenantId_key: { tenantId, key } } })).value;
    expect(await get(t1.tenant.id, 'p12_password')).toMatch(/^v2\./);
    expect(decryptString(await get(t1.tenant.id, 'p12_password'), settingContext('p12_password', t1.tenant.id))).toBe('p12-uno');
    expect(decryptString(await get(t1.tenant.id, 'smtp_pass'), settingContext('smtp_pass', t1.tenant.id))).toBe('smtp-uno');
    expect(decryptString(await get(t2.tenant.id, 'smtp_pass'), settingContext('smtp_pass', t2.tenant.id))).toBe('smtp-en-claro');
    expect(await get(t3.tenant.id, 'p12_password')).toBe(unreadable);          // no se destruye lo que no se puede leer
    expect(await get(t4.tenant.id, 'smtp_pass')).toBe(alreadyV2);

    const second = await upgradeLegacyCiphertexts(appPrisma, quiet);
    expect(second.upgraded).toBe(0);
  });
});

describe('M1 · subida de certificado', () => {
  let a: Awaited<ReturnType<typeof makeTenant>>;
  let b: Awaited<ReturnType<typeof makeTenant>>;
  let itA: string; let nurseA: string;
  let fetchSpy: jest.SpyInstance;
  const certsDir = path.join(process.cwd(), 'uploads', 'certs');
  const certFile = (t: { id: string }) => path.join(certsDir, `${t.id}.p12`);
  // uploads/certs lo comparten los archivos de test que corren en paralelo: solo se miran y borran los de A y B
  const ownCerts = () => (fs.existsSync(certsDir) ? fs.readdirSync(certsDir) : []).filter(f => f.startsWith(a.tenant.id) || f.startsWith(b.tenant.id));
  const tmpDir = path.join(process.cwd(), 'uploads', 'tmp');
  const tmpBefore = fs.existsSync(tmpDir) ? fs.readdirSync(tmpDir) : [];

  const engineCalls = () => fetchSpy.mock.calls.filter(([url]) => String(url).includes('/api/pdf/validate-cert'));
  const mockEngine = (res: () => Response | Promise<Response>) => {
    const real = global.fetch;
    fetchSpy.mockImplementation((url: string | URL | Request, init?: RequestInit) => (String(url).includes('/api/pdf/validate-cert') ? Promise.resolve(res()) : real(url, init)));
  };
  const upload = (token: string | null, opts: { file?: Buffer | null; name?: string; password?: string | null; tenant?: string } = {}) => {
    const req = api().post('/api/certificate').set('X-Tenant-Id', opts.tenant ?? a.tenant.id);
    if (token) req.set('Authorization', `Bearer ${token}`);
    if (opts.password !== null) req.field('password', opts.password ?? 'clave-p12');
    if (opts.file !== null) req.attach('certificate', opts.file ?? P12, { filename: opts.name ?? 'cert.p12', contentType: 'application/x-pkcs12' });
    return req;
  };
  const storedPassword = async (tenantId: string) => (await prisma.setting.findUnique({ where: { tenantId_key: { tenantId, key: 'p12_password' } } }))?.value;

  beforeAll(async () => {
    a = await makeTenant(); b = await makeTenant();
    await makeUser(a.tenant.id, 'IT', { operatorId: 'A-IT', pin: '1111' });
    await makeUser(a.tenant.id, 'nurse', { operatorId: 'A-ENF', pin: '2222' });
    itA = await sessionFor(a.tenant, a.password, 'A-IT', '1111');
    nurseA = await sessionFor(a.tenant, a.password, 'A-ENF', '2222');
  });
  beforeEach(() => { fetchSpy = jest.spyOn(global, 'fetch'); process.env.ENGINE_API_KEY = 'k'.repeat(40); });
  afterEach(async () => {
    fetchSpy.mockRestore();
    await prisma.setting.deleteMany({ where: { key: 'p12_password' } });
    for (const f of ownCerts()) fs.rmSync(path.join(certsDir, f), { force: true });
  });
  afterAll(() => { delete process.env.ENGINE_API_KEY; });

  it('certificado válido: se guarda con permisos 0600 y la contraseña cifrada (AES-GCM) ligada al departamento', async () => {
    mockEngine(() => engineResponse(200, INFO));
    const res = await upload(itA, { password: 'mi-clave-p12' });

    expect(res.status).toBe(200);
    expect(res.body.certificate).toMatchObject({ subject: INFO.subject, daysRemaining: 217, selfSigned: true });
    expect(JSON.stringify(res.body)).not.toContain('mi-clave-p12');

    expect(fs.readFileSync(certFile(a.tenant)).equals(P12)).toBe(true);
    expect(fs.statSync(certFile(a.tenant)).mode & 0o777).toBe(0o600);
    expect(ownCerts()).toEqual([`${a.tenant.id}.p12`]);          // sin temporales
    expect(fs.existsSync(tmpDir) ? fs.readdirSync(tmpDir) : []).toEqual(tmpBefore);      // multer ya no deja temporales

    const stored = (await storedPassword(a.tenant.id))!;
    expect(stored).toMatch(/^v2\./);
    expect(decryptString(stored, settingContext('p12_password', a.tenant.id))).toBe('mi-clave-p12');
    expect(() => decryptString(stored, settingContext('p12_password', b.tenant.id))).toThrow(CryptoError);

    // el motor recibió el archivo, la contraseña y la clave de acceso
    const [, init] = engineCalls()[0];
    expect((init.body as FormData).get('cert_pass')).toBe('mi-clave-p12');
    expect(init.headers['X-Engine-Key']).toBe('k'.repeat(40));
  });

  it('si el motor rechaza el certificado NO se guarda nada y se informa del motivo', async () => {
    mockEngine(() => engineResponse(400, { detail: 'Contraseña incorrecta o archivo PKCS#12 inválido.' }));
    const res = await upload(itA);
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Contraseña incorrecta');
    expect(fs.existsSync(certFile(a.tenant))).toBe(false);
    expect(await storedPassword(a.tenant.id)).toBeUndefined();
  });

  it.each([
    [422, 'El certificado caducó el 2024-01-01.'],
    [422, 'El certificado no está habilitado para firmar (uso de clave).'],
    [413, 'El certificado es demasiado grande.'],
  ])('motor responde %i (%s): se propaga y no se guarda', async (status, detail) => {
    mockEngine(() => engineResponse(status, { detail }));
    const res = await upload(itA);
    expect(res.status).toBe(status);
    expect(res.body.error).toBe(detail);
    expect(fs.existsSync(certFile(a.tenant))).toBe(false);
  });

  it('un certificado rechazado no pisa el que ya estaba configurado', async () => {
    mockEngine(() => engineResponse(200, INFO));
    await upload(itA, { password: 'clave-buena' });
    const before = fs.readFileSync(certFile(a.tenant));
    const passBefore = await storedPassword(a.tenant.id);

    mockEngine(() => engineResponse(422, { detail: 'El certificado caducó el 2024-01-01.' }));
    const res = await upload(itA, { file: Buffer.concat([Buffer.from([0x30]), crypto.randomBytes(100)]), password: 'otra' });
    expect(res.status).toBe(422);
    expect(fs.readFileSync(certFile(a.tenant)).equals(before)).toBe(true);
    expect(await storedPassword(a.tenant.id)).toBe(passBefore);
  });

  it('subir uno nuevo válido sustituye archivo y contraseña juntos', async () => {
    mockEngine(() => engineResponse(200, INFO));
    await upload(itA, { password: 'primera' });
    const second = Buffer.concat([Buffer.from([0x30, 0x82]), crypto.randomBytes(500)]);
    expect((await upload(itA, { file: second, password: 'segunda' })).status).toBe(200);
    expect(fs.readFileSync(certFile(a.tenant)).equals(second)).toBe(true);
    expect(decryptString((await storedPassword(a.tenant.id))!, settingContext('p12_password', a.tenant.id))).toBe('segunda');
  });

  it('motor caído → 503 y nada guardado', async () => {
    mockEngine(() => Promise.reject(new Error('ECONNREFUSED')));
    const res = await upload(itA);
    expect(res.status).toBe(503);
    expect(fs.existsSync(certFile(a.tenant))).toBe(false);
    expect(await storedPassword(a.tenant.id)).toBeUndefined();
  });

  it('clave de acceso rechazada por el motor → 502', async () => {
    mockEngine(() => engineResponse(401, { detail: 'Clave del motor no válida o ausente.' }));
    expect((await upload(itA)).status).toBe(502);
  });

  describe('límites y validaciones previas (el motor ni se entera)', () => {
    beforeEach(() => mockEngine(() => engineResponse(200, INFO)));

    it('archivo mayor que el límite → 413', async () => {
      const big = Buffer.concat([Buffer.from([0x30]), Buffer.alloc(MAX_CERTIFICATE_BYTES + 10)]);
      const res = await upload(itA, { file: big });
      expect(res.status).toBe(413);
      expect(engineCalls()).toHaveLength(0);
      expect(ownCerts()).toEqual([]);
    });

    it('extensión no permitida → 400', async () => {
      const res = await upload(itA, { name: 'certificado.txt' });
      expect(res.status).toBe(400);
      expect(engineCalls()).toHaveLength(0);
    });

    it('contenido que no es DER (no empieza por 0x30) → 400', async () => {
      const res = await upload(itA, { file: Buffer.from('%PDF-1.4 esto no es un p12') });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/PKCS#12/);
      expect(engineCalls()).toHaveLength(0);
    });

    it('sin archivo, sin contraseña o con contraseña desmesurada → 400', async () => {
      expect((await upload(itA, { file: null })).status).toBe(400);
      expect((await upload(itA, { password: null })).status).toBe(400);
      expect((await upload(itA, { password: 'x'.repeat(257) })).status).toBe(400);
      expect(engineCalls()).toHaveLength(0);
    });

    it('un archivo con otro nombre de campo se rechaza', async () => {
      const res = await api().post('/api/certificate').set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${itA}`)
        .field('password', 'x').attach('otro_campo', P12, { filename: 'c.p12' });
      expect(res.status).toBe(400);
    });

    it('solo IT puede subirlo (403) y sin sesión es 401; en ambos casos no se llama al motor', async () => {
      expect((await upload(nurseA)).status).toBe(403);
      expect((await upload(null)).status).toBe(401);
      expect(engineCalls()).toHaveLength(0);
    });
  });
});

describe('M1 · uso del certificado al firmar', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  const pdf = path.join(os.tmpdir(), `m1-${process.pid}.pdf`);
  const certsDir = path.join(process.cwd(), 'uploads', 'certs');
  let fetchSpy: jest.SpyInstance;
  const sign = () => TsaService.flattenAndSignPdf(pdf, 'f.pdf', 'doc-1', [], t.tenant.id);

  beforeAll(async () => { t = await makeTenant(); fs.writeFileSync(pdf, MINIMAL_PDF); });
  beforeEach(() => {
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(Buffer.from('%PDF firmado'), { status: 200 }));
    fs.mkdirSync(certsDir, { recursive: true });
  });
  afterEach(async () => {
    fetchSpy.mockRestore();
    await prisma.setting.deleteMany({ where: { key: 'p12_password' } });
    fs.rmSync(path.join(certsDir, `${t.tenant.id}.p12`), { force: true });   // solo el suyo: el directorio es compartido
  });
  afterAll(() => fs.rmSync(pdf, { force: true }));

  const putCert = () => fs.writeFileSync(path.join(certsDir, `${t.tenant.id}.p12`), P12);
  const putPassword = (value: string) => prisma.setting.create({ data: { tenantId: t.tenant.id, key: 'p12_password', value } });

  it('con certificado y contraseña válidos envía al motor el archivo y la contraseña DESCIFRADA', async () => {
    putCert();
    await putPassword(encryptString('la-clave', settingContext('p12_password', t.tenant.id)));
    await sign();
    const form = fetchSpy.mock.calls[0][1].body as FormData;
    expect(form.get('cert_pass')).toBe('la-clave');
    expect(form.get('cert_file')).toBeInstanceOf(Blob);
  });

  it('sigue funcionando con una contraseña guardada en el formato antiguo (antes de migrar)', async () => {
    putCert();
    await putPassword(legacyCbc('clave-vieja'));
    await sign();
    expect((fetchSpy.mock.calls[0][1].body as FormData).get('cert_pass')).toBe('clave-vieja');
  });

  it('sin certificado propio no adjunta nada (usa el del motor)', async () => {
    await sign();
    const form = fetchSpy.mock.calls[0][1].body as FormData;
    expect(form.get('cert_file')).toBeNull();
    expect(form.get('cert_pass')).toBeNull();
  });

  it('hay certificado pero falta la contraseña → 422; NO se cae en silencio al certificado por defecto', async () => {
    putCert();
    await expect(sign()).rejects.toMatchObject({ statusCode: 422, message: expect.stringContaining('falta su contraseña') });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('contraseña ilegible (otro departamento, manipulada o CRYPTO_SECRET distinto) → 422 con instrucciones, sin llamar al motor', async () => {
    putCert();
    await putPassword(encryptString('x', settingContext('p12_password', 'otro-departamento')));
    await expect(sign()).rejects.toMatchObject({ statusCode: 422, message: expect.stringContaining('no se puede descifrar') });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
