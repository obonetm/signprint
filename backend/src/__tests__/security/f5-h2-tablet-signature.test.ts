import '../test-db';
import fs from 'fs';
import path from 'path';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { removeTestDb } from '../test-db';
import { api, deviceTokenFor, deviceTokenOf, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';

jest.mock('../../services/tsa.service', () => ({
  TsaService: { flattenAndSignPdf: jest.fn().mockResolvedValue({ pdf: Buffer.from('%PDF-1.4 firmado'), timestamp: 'STAMPED' }) },
}));

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ELEMENTS = [{ tipo: 'firma', valor: PNG, x: 10, y: 10, width: 100, height: 40, pagina: 1 }];

/** Regresión de H-2 (Fase 5): la firma exige el token de la tablet que reclamó el documento. */
describe('H-2 · firma ligada a la tablet', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let nurse: string;
  let tabletA: string;

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-H2', pin: '2468' });
    nurse = await sessionFor(t.tenant, t.password, 'ENF-H2', '2468');
    tabletA = deviceTokenOf(nurse);
  });
  afterAll(async () => {
    fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
    await prisma.$disconnect(); removeTestDb();
  });

  const claimedDoc = async (device: string | null, bodyTabletId = 'TAB-CUERPO') => {
    const rel = `${t.tenant.id}/pending/h2-${crypto.randomBytes(4).toString('hex')}.pdf`;
    fs.mkdirSync(path.join(process.cwd(), 'uploads', path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(process.cwd(), 'uploads', rel), MINIMAL_PDF);
    const doc = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'f.pdf', pdfFilePath: rel } });
    let req = api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`);
    if (device) req = req.set('X-Device-Token', device);
    const claim = await req.send({ tabletId: bodyTabletId });
    expect(claim.status).toBe(200);
    return { id: doc.id, version: claim.body.document.version as number };
  };
  const sign = (d: { id: string; version: number }, device: string | null) => {
    let req = api().post(`/api/documents/${d.id}/sign`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`);
    if (device) req = req.set('X-Device-Token', device);
    return req.send({ elements: ELEMENTS, version: d.version });
  };
  const tabletIdOf = (device: string) => (jwt.decode(device) as { tid: string }).tid;

  it('el login de departamento entrega una identidad de tablet generada por el servidor', async () => {
    const res = await api().post('/api/tenants/login').send({ slug: t.tenant.slug, password: t.password, tabletId: 'ELEGIDA' });
    expect(res.body.tabletId).toMatch(/^TABLET-[0-9A-F]{10}$/);
    expect(tabletIdOf(res.body.deviceToken)).toBe(res.body.tabletId);
  });

  it('el reclamo guarda la tablet del token, no la del cuerpo', async () => {
    const d = await claimedDoc(tabletA, 'SUPLANTADA');
    expect((await prisma.document.findUniqueOrThrow({ where: { id: d.id } })).lockedByTabletId).toBe(tabletIdOf(tabletA));
  });

  it('sin token de dispositivo (solo el JWT del profesional) no se firma', async () => {
    const d = await claimedDoc(tabletA);
    const res = await sign(d, null);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('DEVICE_TOKEN_REQUIRED');
    expect((await prisma.document.findUniqueOrThrow({ where: { id: d.id } })).status).toBe('PROCESSING');
  });

  it('con el JWT del profesional copiado a OTRA tablet del departamento no se firma', async () => {
    const d = await claimedDoc(tabletA);
    const tabletB = await deviceTokenFor(t.tenant.slug, t.password);
    const res = await sign(d, tabletB);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('TABLET_MISMATCH');
    expect((await prisma.document.findUniqueOrThrow({ where: { id: d.id } })).status).toBe('PROCESSING');
  });

  it('un token de dispositivo de otro departamento o falsificado no vale', async () => {
    const d = await claimedDoc(tabletA);
    const other = await makeTenant();
    expect((await sign(d, await deviceTokenFor(other.tenant.slug, other.password))).body.code).toBe('DEVICE_TOKEN_REQUIRED');
    const forged = jwt.sign({ ...(jwt.decode(tabletA) as jwt.JwtPayload) }, 'otra-clave');
    expect((await sign(d, forged)).body.code).toBe('DEVICE_TOKEN_REQUIRED');
  });

  it('un token de dispositivo sin identidad de tablet no vale ni para reclamar ni para firmar', async () => {
    const d = await claimedDoc(tabletA);
    const { tenantId, kind, pv } = jwt.decode(tabletA) as jwt.JwtPayload;
    const withoutTid = jwt.sign({ tenantId, kind, pv }, process.env.JWT_SECRET!, { issuer: 'clinicsign-auth', audience: 'clinicsign-device', expiresIn: '1h' });
    expect((await sign(d, withoutTid)).body.code).toBe('DEVICE_TOKEN_REQUIRED');
    const doc = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'g.pdf', pdfFilePath: null } });
    const claim = await api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`)
      .set('X-Device-Token', withoutTid).send({ tabletId: 'TAB-CUERPO' });
    expect(claim.status).toBe(403);
  });

  it('un reclamo sin token de dispositivo se rechaza: la tablet nunca sale del cuerpo', async () => {
    const doc = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'h.pdf', pdfFilePath: null } });
    const claim = await api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`)
      .send({ tabletId: 'TAB-ANTIGUA' });
    expect(claim.status).toBe(403);
    expect(claim.body.code).toBe('DEVICE_TOKEN_REQUIRED');
    expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).lockedByTabletId).toBeNull();
  });

  it('desde la tablet que lo reclamó sí se firma', async () => {
    const d = await claimedDoc(tabletA);
    const res = await sign(d, tabletA);
    expect(res.status).toBe(200);
    const row = await prisma.document.findUniqueOrThrow({ where: { id: d.id } });
    expect(row.status).toBe('COMPLETED');
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { documentId: d.id, eventType: 'DOCUMENT_SIGNED' } });
    expect(entry.description).toContain(tabletIdOf(tabletA));
  });
});
