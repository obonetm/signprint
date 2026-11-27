import '../test-db';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { removeTestDb } from '../test-db';
import { makeTenant, prisma } from '../helpers';
import { renewDueArchiveTimestamps } from '../../services/archive-renewal.service';
import { findPublicVerification } from '../../services/verification.service';

/** E5 · Renovación del sello de tiempo de archivo: revisión incremental, huellas anteriores válidas, auditoría. */
describe('E5 · renovación del sello de archivo', () => {
  const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
  let fetchSpy: jest.SpyInstance;
  afterEach(() => fetchSpy?.mockRestore());
  const created: string[] = [];
  afterAll(async () => {
    for (const dir of created) fs.rmSync(dir, { recursive: true, force: true });
    await prisma.$disconnect(); removeTestDb();
  });

  async function sealedDoc(expiresInDays: number) {
    const { tenant } = await makeTenant();
    const rel = path.join(tenant.id, 'signed', `${crypto.randomUUID()}.pdf`);
    const abs = path.join(process.cwd(), 'uploads', rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    created.push(path.join(process.cwd(), 'uploads', tenant.id));
    const pdf = Buffer.from(`%PDF-1.7\n${crypto.randomUUID()}\n%%EOF\n`);
    fs.writeFileSync(abs, pdf);
    const doc = await prisma.document.create({
      data: {
        tenantId: tenant.id, originPc: 'PC', filename: 'x.pdf', status: 'COMPLETED', signedAt: new Date(),
        signedPdfPath: rel, signedPdfSha256: sha(pdf), verificationCode: `TEST-${crypto.randomBytes(6).toString('hex').toUpperCase()}`,
        padesLevel: 'B-LTA', archiveExpiresAt: new Date(Date.now() + expiresInDays * 86_400_000),
      },
    });
    return { doc, abs, pdf };
  }

  const engineReturns = (body: (input: Buffer) => Buffer, status = 200) => {
    fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (_url, init) => {
      const file = (init?.body as FormData).get('file') as Blob;
      const input = Buffer.from(await file.arrayBuffer());
      return new Response(status === 200 ? body(input) : 'x', { status, headers: { 'X-Pades-Level': 'B-LTA', 'X-Archive-Expires': '2031-01-01T00:00:00+00:00' } });
    });
  };

  it('añade la revisión, guarda la huella anterior (sigue verificando) y lo audita', async () => {
    const { doc, abs, pdf } = await sealedDoc(30);
    const far = await sealedDoc(400); // caduca lejos: no se toca
    engineReturns(input => Buffer.concat([input, Buffer.from('\n% nuevo sello de archivo\n%%EOF\n')]));

    const result = await renewDueArchiveTimestamps();
    expect(result.renewed).toBeGreaterThanOrEqual(1);

    const updated = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
    const onDisk = fs.readFileSync(abs);
    expect(onDisk.subarray(0, pdf.length).equals(pdf)).toBe(true);
    expect(updated.signedPdfSha256).toBe(sha(onDisk));
    expect(JSON.parse(updated.previousPdfSha256s!)).toEqual([sha(pdf)]);
    expect(updated.archiveExpiresAt?.toISOString()).toBe('2031-01-01T00:00:00.000Z');

    const pub = await findPublicVerification(updated.verificationCode!);
    expect(pub?.previousPdfSha256s).toEqual([sha(pdf)]);
    expect(pub?.padesLevel).toBe('B-LTA');

    const log = await prisma.auditLog.findFirst({ where: { documentId: doc.id, eventType: 'ARCHIVE_TIMESTAMP_RENEWED' } });
    expect(log).not.toBeNull();
    expect((await prisma.document.findUniqueOrThrow({ where: { id: far.doc.id } })).previousPdfSha256s).toBeNull();
  });

  it('rechaza una respuesta que no es una revisión incremental y no toca el archivo', async () => {
    const { doc, abs, pdf } = await sealedDoc(10);
    engineReturns(() => Buffer.from('%PDF-1.7 otro documento distinto y más largo que el original…'));
    await renewDueArchiveTimestamps();
    expect(fs.readFileSync(abs).equals(pdf)).toBe(true);
    expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).signedPdfSha256).toBe(sha(pdf));
  });

  it('con la TSA desactivada en el motor (409) no renueva nada', async () => {
    const { doc, pdf } = await sealedDoc(5);
    engineReturns(i => i, 409);
    const result = await renewDueArchiveTimestamps();
    expect(result.renewed).toBe(0);
    expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).signedPdfSha256).toBe(sha(pdf));
  });
});
