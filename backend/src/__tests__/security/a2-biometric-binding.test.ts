import '../test-db';
import fs from 'fs';
import os from 'os';
import path from 'path';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { removeTestDb } from '../test-db';
import { api, deviceTokenOf, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { encryptLikeTablet, FINGER_EVIDENCE, PEN_EVIDENCE } from '../biometric-helpers';
import { BiometricKeyService } from '../../services/biometric-key.service';
import { bindingAad, hashNonce, sha256Hex, type BiometricBinding } from '../../services/biometric-binding';

jest.mock('../../services/tsa.service', () => ({
  TsaService: { flattenAndSignPdf: jest.fn().mockResolvedValue({ pdf: Buffer.from('%PDF-1.4 firmado'), timestamp: 'STAMPED' }) },
}));

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const OTHER_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const ELEMENTS = [{ tipo: 'firma', valor: PNG, x: 10, y: 10, width: 100, height: 40, pagina: 1 }];
const RECORD = { format: 'clinicsign-biometric-capture', version: 1, fields: [{ fieldId: 'f1', strokes: [] }] };

/** Regresión de A2 (plan de evolución): el vector biométrico queda ligado a documento, PDF, reclamo y firmas. */
describe('A2 · vector biométrico vinculado al documento', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let nurse: string;
  let tablet: string;
  let keysDir: string;
  const PDF_SHA = sha256Hex(MINIMAL_PDF);

  beforeAll(async () => {
    keysDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2-keys-'));
    process.env.BIOMETRIC_KEYS_DIR = keysDir;
    BiometricKeyService.init();
    t = await makeTenant();
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-A2', pin: '1357' });
    nurse = await sessionFor(t.tenant, t.password, 'ENF-A2', '1357');
    tablet = deviceTokenOf(nurse);
  });
  afterAll(async () => {
    fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
    fs.rmSync(keysDir, { recursive: true, force: true });
    await prisma.$disconnect(); removeTestDb();
  });

  const newDoc = async (data: Record<string, unknown> = {}) => {
    const rel = `${t.tenant.id}/pending/a2-${crypto.randomBytes(4).toString('hex')}.pdf`;
    fs.mkdirSync(path.join(process.cwd(), 'uploads', path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(process.cwd(), 'uploads', rel), MINIMAL_PDF);
    return prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'f.pdf', pdfFilePath: rel, ...data } });
  };
  const claim = (id: string) =>
    api().post(`/api/documents/${id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', tablet).send({});
  const release = (id: string) =>
    api().delete(`/api/documents/${id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', tablet);
  const claimed = async () => {
    const doc = await newDoc();
    const res = await claim(doc.id);
    expect(res.status).toBe(200);
    return { id: doc.id, version: res.body.document.version as number, nonce: res.body.signNonce as string };
  };
  const sign = (d: { id: string; version: number }, encryptedVector?: string, elements = ELEMENTS) =>
    api().post(`/api/documents/${d.id}/sign`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`)
      .set('X-Device-Token', tablet).send({ elements, version: d.version, encryptedVector });
  const bindingFor = (d: { id: string; nonce: string }, over: Partial<BiometricBinding> = {}): BiometricBinding => ({
    documentId: d.id, documentSha256: PDF_SHA, nonce: d.nonce, signatureSha256: [sha256Hex(PNG)], evidence: [PEN_EVIDENCE], ...over,
  });
  const row = (id: string) => prisma.document.findUniqueOrThrow({ where: { id } });
  const signedEntry = (id: string) => prisma.auditLog.findFirstOrThrow({ where: { documentId: id, eventType: 'DOCUMENT_SIGNED' } });

  it('forma canónica de la AAD (idéntica en frontend-tablet/src/__tests__/biometric-binding.test.ts)', () => {
    expect(bindingAad({ documentId: 'doc-1', documentSha256: 'a'.repeat(64), nonce: 'N'.repeat(43), signatureSha256: ['b'.repeat(64), 'c'.repeat(64)], evidence: [PEN_EVIDENCE, FINGER_EVIDENCE] }))
      .toBe(`CLINICSIGN-BIO-v2\ndoc-1\n${'a'.repeat(64)}\n${'N'.repeat(43)}\n${'b'.repeat(64)},${'c'.repeat(64)}\nweb-pointer|pen|240|240|1|1;web-pointer|touch|120|62.5|0|0`);
  });

  it('el reclamo entrega un nonce de un solo uso y en la BD solo queda su hash', async () => {
    const d = await claimed();
    expect(d.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const r = await row(d.id);
    expect(r.signNonceHash).toBe(hashNonce(d.nonce));
    expect(JSON.stringify(r)).not.toContain(d.nonce);
  });

  it('un sobre v2 bien vinculado firma, consume el nonce y lo deja en la auditoría', async () => {
    const d = await claimed();
    const binding = bindingFor(d);
    const vector = await encryptLikeTablet({ ...RECORD, binding }, binding);
    const res = await sign(d, vector);
    expect(res.status).toBe(200);
    const r = await row(d.id);
    expect(r.status).toBe('COMPLETED');
    expect(r.signNonceHash).toBeNull();
    expect((await signedEntry(d.id)).description).toContain(`vinculado al documento (sobre v2, SHA-256 ${sha256Hex(vector)})`);
    // El custodio descifra y la AAD cuadra
    expect(BiometricKeyService.decrypt(vector)).toMatchObject({ format: 'clinicsign-biometric-capture', binding });
  });

  it('el binding forma parte del cifrado: alterarlo en claro impide descifrar', async () => {
    const d = { id: 'doc-x', nonce: 'n'.repeat(43) };
    const binding = bindingFor(d);
    const env = JSON.parse(Buffer.from(await encryptLikeTablet(RECORD, binding), 'base64').toString());
    env.binding.documentId = 'otro-documento';
    expect(() => BiometricKeyService.decrypt(Buffer.from(JSON.stringify(env)).toString('base64'))).toThrow();
  });

  it('un nonce que no es el del reclamo → 409 y el documento sigue bloqueado', async () => {
    const d = await claimed();
    const binding = bindingFor(d, { nonce: crypto.randomBytes(32).toString('base64url') });
    const res = await sign(d, await encryptLikeTablet(RECORD, binding));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SIGN_SESSION_MISMATCH');
    expect((await row(d.id)).status).toBe('PROCESSING');
  });

  it('liberar y volver a reclamar invalida el nonce anterior', async () => {
    const d = await claimed();
    expect((await release(d.id)).status).toBe(200);
    expect((await row(d.id)).signNonceHash).toBeNull();
    const again = await claim(d.id);
    expect(again.body.signNonce).not.toBe(d.nonce);
    const stale = bindingFor(d);
    const res = await sign({ id: d.id, version: again.body.document.version }, await encryptLikeTablet(RECORD, stale));
    expect(res.body.code).toBe('SIGN_SESSION_MISMATCH');
  });

  it('si la tablet firmó otro PDF → 422 DOCUMENT_HASH_MISMATCH', async () => {
    const d = await claimed();
    const res = await sign(d, await encryptLikeTablet(RECORD, bindingFor(d, { documentSha256: sha256Hex('otro pdf') })));
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('DOCUMENT_HASH_MISMATCH');
  });

  it('un vector capturado para otras imágenes de firma → 422 BIOMETRIC_BINDING_MISMATCH', async () => {
    const d = await claimed();
    const vector = await encryptLikeTablet(RECORD, bindingFor(d));
    const res = await sign(d, vector, [{ ...ELEMENTS[0], valor: OTHER_PNG }]);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('BIOMETRIC_BINDING_MISMATCH');
  });

  it('un vector trasplantado desde otro documento → 422', async () => {
    const a = await claimed();
    const b = await claimed();
    const vectorOfA = await encryptLikeTablet(RECORD, bindingFor(a));
    const res = await sign(b, vectorOfA);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('BIOMETRIC_BINDING_MISMATCH');
    expect((await row(b.id)).status).toBe('PROCESSING');
  });

  it('un sobre v1 (sin vinculación) en un reclamo con nonce → 422 BIOMETRIC_BINDING_REQUIRED', async () => {
    const d = await claimed();
    const res = await sign(d, await encryptLikeTablet(RECORD));
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('BIOMETRIC_BINDING_REQUIRED');
  });

  it('un documento reclamado antes de A2 (sin nonce) admite el sobre v1 y la auditoría lo indica', async () => {
    const tabletId = (jwt.decode(tablet) as { tid: string }).tid;
    const doc = await newDoc({ status: 'PROCESSING', lockedByTabletId: tabletId, lockedByOperatorId: 'ENF-A2', lockedAt: new Date() });
    const res = await sign({ id: doc.id, version: doc.version }, await encryptLikeTablet(RECORD));
    expect(res.status).toBe(200);
    expect((await signedEntry(doc.id)).description).toContain('SIN vinculación (sobre v1');
  });

  it('sin vector biométrico la firma sigue siendo posible y la auditoría lo dice', async () => {
    const d = await claimed();
    expect((await sign(d)).status).toBe(200);
    expect((await signedEntry(d.id)).description).toContain('Sin vector biométrico.');
  });

  it('rechaza con 400 un binding mal formado o una versión desconocida', async () => {
    const d = await claimed();
    const good = JSON.parse(Buffer.from(await encryptLikeTablet(RECORD, bindingFor(d)), 'base64').toString());
    const variants = [
      { ...good, binding: { ...good.binding, documentSha256: 'xyz' } },
      { ...good, binding: { ...good.binding, nonce: 'corto' } },
      { ...good, binding: { ...good.binding, signatureSha256: [] } },
      { ...good, binding: { ...good.binding, evidence: [] } },
      { ...good, binding: { ...good.binding, evidence: [{ ...PEN_EVIDENCE, source: 'otro' }] } },
      { ...good, binding: undefined },
      { ...good, v: 3 },
    ];
    for (const env of variants) {
      const res = await sign(d, Buffer.from(JSON.stringify(env)).toString('base64'));
      expect(res.status).toBe(400);
    }
    expect((await row(d.id)).status).toBe('PROCESSING');
  });
});
