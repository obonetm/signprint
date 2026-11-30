import '../test-db';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { removeTestDb } from '../test-db';
import { api, deviceTokenOf, jsonRead, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { JWT_SECRET } from '../../config';
import { offlineAad, OFFLINE_ENVELOPE_ALG } from '../../services/offline-queue.service';

jest.mock('../../services/tsa.service', () => ({
  TsaService: { flattenAndSignPdf: jest.fn().mockResolvedValue({ pdf: Buffer.from('%PDF-1.4 firmado'), timestamp: 'STAMPED' }) },
}));

/**
 * ADR-0016 (PD-07 · T-07.1/T-07.3): firmas de la cola sin conexión selladas para el servidor. El sobre se cifra aquí como
 * lo hace la tablet (AES-256-GCM con AAD + RSA-OAEP-256 con la clave pública de la cola).
 */

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const sha256 = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex');
const ELEMENTS = [{ tipo: 'firma', valor: PNG, x: 10, y: 10, width: 100, height: 40, pagina: 1 }];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinicsign-queue-'));
const keyFile = path.join(dir, 'offline_queue_key');
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }));
const keyId = crypto.createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex');

interface SealOptions { aadDocumentId?: string; keyId?: string; tamper?: boolean; signatureId?: string }
function seal(tenantId: string, documentId: string, authToken: string, body: unknown, opts: SealOptions = {}) {
  const signatureId = opts.signatureId ?? crypto.randomUUID();
  const aesKey = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
  cipher.setAAD(Buffer.from(offlineAad(tenantId, opts.aadDocumentId ?? documentId, signatureId), 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ authToken, body }), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  if (opts.tamper) ciphertext[0] ^= 0xff;
  const encryptedKey = crypto.publicEncrypt({ key: publicKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, aesKey);
  return {
    v: 1, alg: OFFLINE_ENVELOPE_ALG, keyId: opts.keyId ?? keyId, signatureId,
    encryptedKey: encryptedKey.toString('base64url'), iv: iv.toString('base64url'), ciphertext: ciphertext.toString('base64url'),
  };
}

const previousKeyFile = process.env.OFFLINE_QUEUE_KEY_FILE;
let t: Awaited<ReturnType<typeof makeTenant>>;
let nurse: string;
let tablet: string;

beforeAll(async () => {
  process.env.OFFLINE_QUEUE_KEY_FILE = keyFile;
  t = await makeTenant();
  await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-T07', pin: '2468' });
  await makeUser(t.tenant.id, 'IT', { operatorId: 'IT-T07', pin: '1357' });
  nurse = await sessionFor(t.tenant, t.password, 'ENF-T07', '2468');
  tablet = deviceTokenOf(nurse);
});
afterAll(async () => {
  if (previousKeyFile === undefined) delete process.env.OFFLINE_QUEUE_KEY_FILE; else process.env.OFFLINE_QUEUE_KEY_FILE = previousKeyFile;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
  await prisma.$disconnect();
  removeTestDb();
});

const claimedDoc = async (session = nurse) => {
  const rel = `${t.tenant.id}/pending/t07-${crypto.randomBytes(4).toString('hex')}.pdf`;
  fs.mkdirSync(path.join(process.cwd(), 'uploads', path.dirname(rel)), { recursive: true });
  fs.writeFileSync(path.join(process.cwd(), 'uploads', rel), MINIMAL_PDF);
  const doc = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'f.pdf', pdfFilePath: rel } });
  const claim = await api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id)
    .set('Authorization', `Bearer ${session}`).set('X-Device-Token', tablet).send({});
  expect(claim.status).toBe(200);
  return { id: doc.id, version: claim.body.document.version as number };
};
const sendSealed = (documentId: string, envelope: unknown, device: string | null = tablet) => {
  let req = api().post(`/api/documents/${documentId}/sign-sealed`).set('X-Tenant-Id', t.tenant.id);
  if (device) req = req.set('X-Device-Token', device);
  return req.send(envelope as object);
};

describe('ADR-0016 · clave pública de la cola', () => {
  it('la tablet obtiene la clave pública con su sesión y su token de dispositivo; sin tablet, no', async () => {
    const ok = await api().get('/api/documents/offline-key').set('X-Tenant-Id', t.tenant.id)
      .set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', tablet);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ keyId, alg: OFFLINE_ENVELOPE_ALG });
    expect(ok.body.publicKeyPem).toContain('BEGIN PUBLIC KEY');
    // T-07.2/T-07.4: límites que aplica la tablet
    expect(ok.body.limits).toEqual({ maxSignatures: 20, maxHours: 12, maxClockSkewMs: 300_000 });
    expect(JSON.stringify(ok.body)).not.toContain('PRIVATE');

    const noTablet = await api().get('/api/documents/offline-key').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`);
    expect(noTablet.status).toBe(403);
  });
});

describe('ADR-0016 · firma sellada sin conexión', () => {
  it('se firma con el token de dispositivo y la sesión del sobre, aunque el profesional ya cerrara sesión; el mismo sobre no firma dos veces', async () => {
    const d = await claimedDoc();
    const envelope = seal(t.tenant.id, d.id, nurse, { elements: ELEMENTS, version: d.version });

    // Cambio de turno: el profesional cierra sesión. Su JWT ya no sirve para una petición normal…
    const logout = await api().post('/api/users/logout').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', tablet);
    expect(logout.status).toBeLessThan(300);
    const direct = await api().post(`/api/documents/${d.id}/sign`).set('X-Tenant-Id', t.tenant.id)
      .set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', tablet).send({ elements: ELEMENTS, version: d.version });
    expect(direct.status).toBe(401);

    // …pero la firma que hizo con esa sesión, sellada, sí se recibe
    const res = await sendSealed(d.id, envelope);
    expect([200, 202]).toContain(res.status);
    const doc = await prisma.document.findUniqueOrThrow({ where: { id: d.id } });
    expect(['COMPLETED', 'PENDING_TIMESTAMP']).toContain(doc.status);
    expect(doc.offlineSignatureId).toBe(envelope.signatureId);

    const again = await sendSealed(d.id, envelope);
    expect(again.status).toBe(200);
    expect(again.body.alreadyApplied).toBe(true);

    // La sesión se recupera para el resto de pruebas
    nurse = await sessionFor(t.tenant, t.password, 'ENF-T07', '2468');
  });

  it('sin token de dispositivo no se acepta (H-2)', async () => {
    const d = await claimedDoc();
    const res = await sendSealed(d.id, seal(t.tenant.id, d.id, nurse, { elements: ELEMENTS, version: d.version }), null);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('DEVICE_TOKEN_REQUIRED');
  });

  it('un sobre de otro documento, alterado o sellado con otra clave se rechaza sin firmar', async () => {
    const d = await claimedDoc();
    const body = { elements: ELEMENTS, version: d.version };

    const otherDoc = await sendSealed(d.id, seal(t.tenant.id, d.id, nurse, body, { aadDocumentId: crypto.randomUUID() }));
    expect(otherDoc.status).toBe(400);
    expect(otherDoc.body.code).toBe('OFFLINE_ENVELOPE_INVALID');

    const tampered = await sendSealed(d.id, seal(t.tenant.id, d.id, nurse, body, { tamper: true }));
    expect(tampered.status).toBe(400);

    const otherKey = await sendSealed(d.id, seal(t.tenant.id, d.id, nurse, body, { keyId: 'a'.repeat(64) }));
    expect(otherKey.status).toBe(409);
    expect(otherKey.body.code).toBe('OFFLINE_KEY_UNKNOWN');

    expect((await prisma.document.findUniqueOrThrow({ where: { id: d.id } })).status).toBe('PROCESSING');
  });

  it('una sesión iniciada hace más de 12 h no vale (OFFLINE_SIGNATURE_MAX_HOURS)', async () => {
    const d = await claimedDoc();
    const claims = jwt.decode(nurse) as jwt.JwtPayload;
    const iat = Math.floor(Date.now() / 1000) - 13 * 3600;
    const old = jwt.sign({ ...claims, iat, exp: iat + 4 * 3600 }, JWT_SECRET, { algorithm: 'HS256' });
    const res = await sendSealed(d.id, seal(t.tenant.id, d.id, old, { elements: ELEMENTS, version: d.version }));
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('OFFLINE_SESSION_EXPIRED');
  });

  it('un JWT falsificado, de un SuperAdmin o de un profesional desactivado no vale (ADR-0018)', async () => {
    const d = await claimedDoc();
    const body = { elements: ELEMENTS, version: d.version };
    const forged = jwt.sign(jwt.decode(nurse) as jwt.JwtPayload, 'otro-secreto', { algorithm: 'HS256' });
    const res = await sendSealed(d.id, seal(t.tenant.id, d.id, forged, body));
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('OFFLINE_SESSION_INVALID');

    // El SuperAdmin no firma: su token no es una sesión de profesional
    const saSession = await sessionFor(t.tenant, t.password, 'IT-T07', '1357');
    const asSa = await sendSealed(d.id, seal(t.tenant.id, d.id, saSession, body));
    expect(asSa.status).toBe(401);
    expect(asSa.body.code).toBe('OFFLINE_SESSION_INVALID');

    // Un profesional desactivado después de firmar sin conexión: su firma ya no se aplica
    const { user, pin } = await makeUser(t.tenant.id, 'nurse');
    const session = await sessionFor(t.tenant, t.password, user.operatorId, pin);
    await prisma.user.update({ where: { id: user.id }, data: { isActive: false } });
    const inactive = await sendSealed(d.id, seal(t.tenant.id, d.id, session, body));
    expect(inactive.status).toBe(403);
    expect(inactive.body.code).toBe('OFFLINE_SIGNER_NOT_ALLOWED');
  });

  it('T-07.3: hora declarada y desfase quedan en las evidencias, marcados como firma sin conexión', async () => {
    const d = await claimedDoc();
    const deviceTime = '2026-11-30T08:15:00.000Z';
    const body = { elements: ELEMENTS, version: d.version, documentSha256: sha256(MINIMAL_PDF), deviceTime, clockSkewMs: -1200, offline: false };
    const res = await sendSealed(d.id, seal(t.tenant.id, d.id, nurse, body));
    expect([200, 202]).toContain(res.status);
    const evidence = jsonRead((await prisma.document.findUniqueOrThrow({ where: { id: d.id } })).evidenceJson) as Record<string, unknown>;
    // `offline` lo pone el servidor (llegó por sign-sealed), no lo que diga el cuerpo
    expect(evidence.deviceClock).toEqual({ declaredTime: deviceTime, clockSkewMs: -1200, offline: true });
  });

  it('T-07.3: documento reemplazado mientras la tablet estaba sin conexión → 409 DOCUMENT_CHANGED, sin firmar', async () => {
    const d = await claimedDoc();
    const body = { elements: ELEMENTS, version: d.version, documentSha256: 'b'.repeat(64) };
    const res = await sendSealed(d.id, seal(t.tenant.id, d.id, nurse, body));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('DOCUMENT_CHANGED');
    const doc = await prisma.document.findUniqueOrThrow({ where: { id: d.id } });
    expect(doc.status).toBe('PROCESSING');
    expect(doc.offlineSignatureId).toBeNull();
  });

  it('T-07.3: documento anulado en el servidor → 409 DOCUMENT_NOT_SIGNABLE, sigue anulado', async () => {
    const d = await claimedDoc();
    await prisma.document.update({ where: { id: d.id }, data: { status: 'CANCELLED' } });
    const res = await sendSealed(d.id, seal(t.tenant.id, d.id, nurse, { elements: ELEMENTS, version: d.version }));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('DOCUMENT_NOT_SIGNABLE');
    expect((await prisma.document.findUniqueOrThrow({ where: { id: d.id } })).status).toBe('CANCELLED');
  });

  it('T-07.3: hash, hora o desfase con formato inválido → 400 SIGN_CONTEXT_INVALID', async () => {
    const d = await claimedDoc();
    for (const bad of [{ documentSha256: 'xyz' }, { deviceTime: 'ayer' }, { clockSkewMs: 1.5 }, { clockSkewMs: 30 * 24 * 3600_000 }]) {
      const res = await sendSealed(d.id, seal(t.tenant.id, d.id, nurse, { elements: ELEMENTS, version: d.version, ...bad }));
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('SIGN_CONTEXT_INVALID');
    }
  });

  it('sin clave configurada responde 503 (la tablet no ofrece firma sin conexión)', async () => {
    delete process.env.OFFLINE_QUEUE_KEY_FILE;
    const res = await api().get('/api/documents/offline-key').set('X-Tenant-Id', t.tenant.id)
      .set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', tablet);
    expect(res.status).toBe(503);
    process.env.OFFLINE_QUEUE_KEY_FILE = keyFile;
  });
});
