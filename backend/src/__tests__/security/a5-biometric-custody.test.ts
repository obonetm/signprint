import '../test-db';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { removeTestDb } from '../test-db';
import { api, deviceTokenOf, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { encryptLikeTablet, PEN_EVIDENCE } from '../biometric-helpers';
import { BiometricKeyService, keyIdOf } from '../../services/biometric-key.service';
import { sha256Hex, type BiometricBinding } from '../../services/biometric-binding';

jest.mock('../../services/tsa.service', () => ({
  TsaService: { flattenAndSignPdf: jest.fn().mockResolvedValue({ pdf: Buffer.from('%PDF-1.4 firmado'), timestamp: 'STAMPED' }) },
}));

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ELEMENTS = [{ tipo: 'firma', valor: PNG, x: 10, y: 10, width: 100, height: 40, pagina: 1 }];

/** Par de claves «de custodia»: en la realidad lo genera tools/biometric-escrow fuera del servidor. */
function custodyKey(bits = 3072) {
  const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: bits });
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  return { pem, keyId: keyIdOf(publicKey) };
}

/** Regresión de A5: las tablets cifran con la clave pública de custodia del departamento; el servidor no descifra. */
describe('A5 · custodia de la clave biométrica', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let other: Awaited<ReturnType<typeof makeTenant>>;
  let nurse: string;
  let it_: string;
  let tablet: string;
  let keysDir: string;
  let escrowA: ReturnType<typeof custodyKey>;
  let escrowB: ReturnType<typeof custodyKey>;

  beforeAll(async () => {
    keysDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a5-keys-'));
    process.env.BIOMETRIC_KEYS_DIR = keysDir;
    delete process.env.BIOMETRIC_SERVER_KEY;
    BiometricKeyService.init();
    t = await makeTenant();
    other = await makeTenant();
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-A5', pin: '1593' });
    await makeUser(t.tenant.id, 'IT', { operatorId: 'IT-A5', pin: '7531' });
    nurse = await sessionFor(t.tenant, t.password, 'ENF-A5', '1593');
    it_ = await sessionFor(t.tenant, t.password, 'IT-A5', '7531');
    tablet = deviceTokenOf(nurse);
    escrowA = custodyKey();
    escrowB = custodyKey();
  });
  afterEach(() => { delete process.env.BIOMETRIC_KEY_GRACE_HOURS; });
  afterAll(async () => {
    fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
    fs.rmSync(keysDir, { recursive: true, force: true });
    await prisma.$disconnect(); removeTestDb();
  });

  const publicKey = (token: string, tenantId = t.tenant.id) =>
    api().get('/api/crypto/public-key').set('X-Tenant-Id', tenantId).set('Authorization', `Bearer ${token}`);
  const importKey = (body: Record<string, unknown>, token = it_) =>
    api().post('/api/settings/biometric-key').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`).send(body);

  /** Reclama un documento nuevo y firma con un vector cifrado con `key` (por defecto, la del servidor). */
  const signWith = async (key?: { pem: string; keyId: string }) => {
    const rel = `${t.tenant.id}/pending/a5-${crypto.randomBytes(4).toString('hex')}.pdf`;
    fs.mkdirSync(path.join(process.cwd(), 'uploads', path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(process.cwd(), 'uploads', rel), MINIMAL_PDF);
    const doc = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'f.pdf', pdfFilePath: rel } });
    const claim = await api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', tablet).send({});
    const binding: BiometricBinding = {
      documentId: doc.id, documentSha256: sha256Hex(MINIMAL_PDF), nonce: claim.body.signNonce, signatureSha256: [sha256Hex(PNG)], evidence: [PEN_EVIDENCE],
    };
    const vector = await encryptLikeTablet({ binding }, binding, key);
    const res = await api().post(`/api/documents/${doc.id}/sign`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`)
      .set('X-Device-Token', tablet).send({ elements: ELEMENTS, version: claim.body.document.version, encryptedVector: vector });
    return { res, vector };
  };

  it('sin clave de custodia la tablet usa la del servidor y el panel lo advierte', async () => {
    const res = await publicKey(nurse);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ keyId: BiometricKeyService.getServerKey()!.keyId, custody: 'server' });
    const status = await api().get('/api/settings/biometric-key').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${it_}`);
    expect(status.body).toMatchObject({ custody: 'server', serverKey: { privateKeyOnServer: true } });
  });

  it('solo IT importa claves, y solo públicas RSA de 3072 bits o más', async () => {
    expect((await importKey({ publicKeyPem: escrowA.pem }, nurse)).status).toBe(403);

    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const rejected = await importKey({ publicKeyPem: privatePem });
    expect(rejected.status).toBe(400);
    expect(rejected.body.code).toBe('PRIVATE_KEY_REJECTED');

    const weak = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString();
    expect((await importKey({ publicKeyPem: weak })).body.code).toBe('INVALID_PUBLIC_KEY');
    expect((await importKey({ publicKeyPem: '-----BEGIN PUBLIC KEY-----\nbasura\n-----END PUBLIC KEY-----' })).status).toBe(400);
    expect(await prisma.biometricKey.count({ where: { tenantId: t.tenant.id } })).toBe(0);
  });

  it('al importar la clave de custodia las tablets cifran con ella y queda auditado', async () => {
    const res = await importKey({ publicKeyPem: escrowA.pem, label: 'Cirugía 2026' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ keyId: escrowA.keyId, custody: 'escrow' });
    expect((await importKey({ publicKeyPem: escrowA.pem })).status).toBe(409);

    expect((await publicKey(nurse)).body).toMatchObject({ keyId: escrowA.keyId, custody: 'escrow' });
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: t.tenant.id, eventType: 'BIOMETRIC_KEY_ROTATED' } });
    expect(entry.operatorId).toBe('IT-A5');
    expect(entry.description).toContain(escrowA.keyId);
    expect(entry.description).toContain('Cirugía 2026');
  });

  it('cada departamento tiene su clave: otro departamento sigue con la del servidor', async () => {
    await makeUser(other.tenant.id, 'nurse', { operatorId: 'ENF-OTRO', pin: '2580' });
    const otherNurse = await sessionFor(other.tenant, other.password, 'ENF-OTRO', '2580');
    expect((await publicKey(otherNurse, other.tenant.id)).body.custody).toBe('server');
  });

  it('una firma cifrada con la clave de custodia se acepta y el servidor NO puede descifrarla', async () => {
    const { res, vector } = await signWith(escrowA);
    expect(res.status).toBe(200);
    let error: unknown;
    try { BiometricKeyService.decrypt(vector); } catch (e) { error = e; }
    expect(error).toMatchObject({ code: 'ESCROW_ONLY' });
  });

  it('la clave del servidor se acepta durante el periodo de gracia (cola offline) y después no', async () => {
    expect((await signWith()).res.status).toBe(200);
    process.env.BIOMETRIC_KEY_GRACE_HOURS = '0';
    const late = (await signWith()).res;
    expect(late.status).toBe(422);
    expect(late.body.code).toBe('BIOMETRIC_KEY_OBSOLETE');
  });

  it('rotación: la clave sustituida vale durante la gracia; una clave desconocida nunca', async () => {
    expect((await importKey({ publicKeyPem: escrowB.pem, label: 'Cirugía 2027' })).status).toBe(201);
    const rows = await prisma.biometricKey.findMany({ where: { tenantId: t.tenant.id }, orderBy: { createdAt: 'asc' } });
    expect(rows.map(r => [r.keyId, r.status])).toEqual([[escrowA.keyId, 'RETIRED'], [escrowB.keyId, 'ACTIVE']]);

    expect((await signWith(escrowB)).res.status).toBe(200);
    expect((await signWith(escrowA)).res.status).toBe(200);
    process.env.BIOMETRIC_KEY_GRACE_HOURS = '0';
    expect((await signWith(escrowA)).res.body.code).toBe('BIOMETRIC_KEY_OBSOLETE');
    expect((await signWith(custodyKey())).res.body.code).toBe('BIOMETRIC_KEY_OBSOLETE');
  });

  it('sin clave del servidor (BIOMETRIC_SERVER_KEY=false) ni de custodia: 503 BIOMETRIC_KEY_MISSING', async () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a5-none-'));
    process.env.BIOMETRIC_KEYS_DIR = emptyDir;
    process.env.BIOMETRIC_SERVER_KEY = 'false';
    try {
      BiometricKeyService.init();
      await expect(BiometricKeyService.getPublicKey(other.tenant.id)).rejects.toMatchObject({ statusCode: 503, code: 'BIOMETRIC_KEY_MISSING' });
      // El departamento con clave de custodia no depende de la del servidor
      await expect(BiometricKeyService.getPublicKey(t.tenant.id)).resolves.toMatchObject({ keyId: escrowB.keyId });
    } finally {
      process.env.BIOMETRIC_KEYS_DIR = keysDir;
      delete process.env.BIOMETRIC_SERVER_KEY;
      BiometricKeyService.init();
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});
