import '../test-db';
import fs from 'fs';
import path from 'path';
import { removeTestDb } from '../test-db';
import { api, deviceTokenOf, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { retryDelayMs, SignatureService } from '../../services/signature.service';
import { verifyAuditChain } from '../../services/audit.service';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ELEMENTS = [{ tipo: 'firma', valor: PNG, x: 10, y: 10, width: 100, height: 40, pagina: 1 }];
const MINUTE = 60_000;

const signedPdf = () =>
  new Response(Buffer.from('%PDF-1.7 /ByteRange firmado'), {
    status: 200,
    headers: { 'Content-Type': 'application/pdf', 'X-Timestamp-Status': 'stamped', 'X-Pades-Level': 'B-LT' },
  });
const engineProblem = (status: number, code: string, message: string) =>
  new Response(JSON.stringify({ detail: { type: `/errors/${code}`, code, message } }), { status, headers: { 'Content-Type': 'application/json' } });
const tsaDown = () => engineProblem(503, 'TSA_UNAVAILABLE', 'Ninguna TSA responde.');

/** T-03.2b y T-03.4 (ADR-0010): sellado pendiente cuando la TSA no responde, reintentos y error de sellado. */
describe('T-03.2 · sellado pendiente y error de sellado', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let nurse: string;
  let itToken: string;
  let fetchSpy: jest.SpyInstance;

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-T032', pin: '1357' });
    await makeUser(t.tenant.id, 'IT', { operatorId: 'IT-T032', pin: '2468' });
    nurse = await sessionFor(t.tenant, t.password, 'ENF-T032', '1357');
    itToken = await sessionFor(t.tenant, t.password, 'IT-T032', '2468');
    process.env.TSA_POLICY = 'strict';
  });
  afterAll(async () => {
    delete process.env.TSA_POLICY;
    fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
    await prisma.$disconnect(); removeTestDb();
  });
  beforeEach(() => { fetchSpy = jest.spyOn(global, 'fetch'); });
  afterEach(() => { fetchSpy.mockRestore(); });

  async function claimedDocument() {
    const rel = `${t.tenant.id}/pending/t032-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`;
    const full = path.join(process.cwd(), 'uploads', rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, MINIMAL_PDF);
    const doc = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'x.pdf', pdfFilePath: rel } });
    const claim = await api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', deviceTokenOf(nurse)).send({ tabletId: 'TAB-T032' });
    expect(claim.status).toBe(200);
    return { doc, version: claim.body.document.version as number };
  }
  const sign = (id: string, version: number) =>
    api().post(`/api/documents/${id}/sign`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', deviceTokenOf(nurse)).send({ elements: ELEMENTS, version });
  const statusOf = async (id: string) => (await prisma.document.findUniqueOrThrow({ where: { id } })).status;

  it('retroceso de los reintentos: 1, 2, 4… minutos, como mucho 1 hora', () => {
    expect([1, 2, 3, 4, 7, 20].map(retryDelayMs)).toEqual([MINUTE, 2 * MINUTE, 4 * MINUTE, 8 * MINUTE, 60 * MINUTE, 60 * MINUTE]);
  });

  it('sin TSA la firma no se pierde: queda pendiente de sello, la tablet queda libre y un reintento la completa', async () => {
    const { doc, version } = await claimedDocument();
    fetchSpy.mockResolvedValue(tsaDown());
    const res = await sign(doc.id, version);
    expect(res.status).toBe(202);
    expect(res.body.message).toMatch(/pendiente del sello de tiempo/i);
    const pendingDoc = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
    expect(pendingDoc.status).toBe('PENDING_TIMESTAMP');
    expect(pendingDoc.lockedByOperatorId).toBeNull();
    expect(await prisma.auditLog.count({ where: { documentId: doc.id, eventType: 'DOCUMENT_SEAL_PENDING' } })).toBe(1);

    // Aún no toca reintentar: no se llama al motor
    fetchSpy.mockClear();
    await SignatureService.retryPendingSeals(new Date());
    expect(fetchSpy).not.toHaveBeenCalled();

    // La TSA vuelve: el reintento sella y confirma
    fetchSpy.mockResolvedValue(signedPdf());
    const counts = await SignatureService.retryPendingSeals(new Date(Date.now() + 2 * MINUTE));
    const left = await prisma.pendingSeal.findUnique({ where: { documentId: doc.id } });
    expect(left?.lastError ?? null).toBeNull();
    expect(counts.sealed).toBeGreaterThanOrEqual(1);
    const done = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
    expect(done.status).toBe('COMPLETED');
    expect(done.signedPdfPath).toBeTruthy();
    expect(done.padesLevel).toBe('B-LT');
    expect(await prisma.pendingSeal.count({ where: { documentId: doc.id } })).toBe(0);
    const signedAudit = await prisma.auditLog.findFirstOrThrow({ where: { documentId: doc.id, eventType: 'DOCUMENT_SIGNED' } });
    expect(signedAudit.description).toMatch(/tras esperar a la TSA/);
    expect((await verifyAuditChain(t.tenant.id)).ok).toBe(true);
  });

  it('si la TSA sigue caída se espacian los reintentos y a los 30 minutos se avisa a IT una sola vez', async () => {
    const { doc, version } = await claimedDocument();
    fetchSpy.mockResolvedValue(tsaDown());
    expect((await sign(doc.id, version)).status).toBe(202);
    const created = (await prisma.pendingSeal.findUniqueOrThrow({ where: { documentId: doc.id } })).createdAt;

    const later = new Date(created.getTime() + 31 * MINUTE);
    await SignatureService.retryPendingSeals(later);
    const row = await prisma.pendingSeal.findUniqueOrThrow({ where: { documentId: doc.id } });
    expect(row.attempts).toBe(1);
    expect(row.nextAttemptAt.getTime()).toBe(later.getTime() + retryDelayMs(1));
    expect(row.alertedAt).not.toBeNull();
    await SignatureService.retryPendingSeals(new Date(later.getTime() + 5 * MINUTE));
    expect(await prisma.auditLog.count({ where: { documentId: doc.id, eventType: 'TSA_PENDING_ALERT' } })).toBe(1);
    expect(await statusOf(doc.id)).toBe('PENDING_TIMESTAMP');
  });

  it('si la autovalidación falla: error de sellado, no se entrega y solo IT puede reintentarlo', async () => {
    const { doc, version } = await claimedDocument();
    fetchSpy.mockResolvedValue(engineProblem(500, 'SEAL_VALIDATION_FAILED', 'El PDF sellado no supera la validación.'));
    const res = await sign(doc.id, version);
    expect(res.status).toBe(202);
    expect(res.body.message).toMatch(/IT lo revisará/);
    expect(await statusOf(doc.id)).toBe('SEAL_ERROR');
    expect((await prisma.pendingSeal.findUniqueOrThrow({ where: { documentId: doc.id } })).state).toBe('FAILED');

    // El cron no toca los documentos con error
    await SignatureService.retryPendingSeals(new Date(Date.now() + 2 * 60 * MINUTE));
    expect((await prisma.pendingSeal.findUniqueOrThrow({ where: { documentId: doc.id } })).attempts).toBe(0);
    expect(await statusOf(doc.id)).toBe('SEAL_ERROR');

    const retry = (token: string) => api().post(`/api/documents/${doc.id}/retry-seal`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`);
    expect((await retry(nurse)).status).toBe(403);
    expect((await retry(itToken)).status).toBe(202);
    expect(await statusOf(doc.id)).toBe('PENDING_TIMESTAMP');

    fetchSpy.mockResolvedValue(signedPdf());
    await SignatureService.retryPendingSeals(new Date(Date.now() + 1000));
    expect(await statusOf(doc.id)).toBe('COMPLETED');
  });
});
