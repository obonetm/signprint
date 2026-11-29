import '../test-db';
import fs from 'fs';
import path from 'path';
import { removeTestDb } from '../test-db';
import { makeTenant, MINIMAL_PDF, prisma } from '../helpers';
import { purgeExpiredDocuments, retentionYears } from '../../services/cron.service';

/** M9-b: plazo de conservación = 5 años desde la firma (desde la creación si no se firmó). Decisión 2026-11-26. */
describe('M9-b · purga RGPD con conservación de 5 años', () => {
  let tenantId: string;
  const uploads = path.join(process.cwd(), 'uploads');
  const yearsAgo = (y: number, extraDays = 0) => { const d = new Date(); d.setFullYear(d.getFullYear() - y); d.setDate(d.getDate() - extraDays); return d; };
  const makeDoc = async (signedAt: Date | null, createdAt: Date) => {
    const rel = `${tenantId}/completed/${Math.random().toString(36).slice(2)}.pdf`;
    fs.mkdirSync(path.dirname(path.join(uploads, rel)), { recursive: true });
    fs.writeFileSync(path.join(uploads, rel), MINIMAL_PDF);
    const doc = await prisma.document.create({ data: { tenantId, originPc: 'PC', filename: 'consentimiento.pdf', status: signedAt ? 'COMPLETED' : 'EXPIRED', signedAt, createdAt, signedPdfPath: rel, extractedMetadata: { DNI: '12345678Z' } } });
    return { doc, file: path.join(uploads, rel) };
  };

  beforeAll(async () => { tenantId = (await makeTenant()).tenant.id; });
  afterAll(async () => { fs.rmSync(path.join(uploads, tenantId), { recursive: true, force: true }); await prisma.$disconnect(); removeTestDb(); });

  it('el plazo por defecto es 5 años', () => { expect(retentionYears()).toBe(5); });

  it('purga lo firmado hace más de 5 años (borra el PDF y anonimiza) y conserva lo que está dentro del plazo', async () => {
    const old = await makeDoc(yearsAgo(5, 1), yearsAgo(5, 2));
    const recent = await makeDoc(yearsAgo(4), yearsAgo(5, 10));        // creado hace >5 años pero firmado hace 4: se conserva
    const unsignedOld = await makeDoc(null, yearsAgo(5, 1));

    const res = await purgeExpiredDocuments();
    expect(res).toEqual({ purged: 2, failed: 0 });

    expect(fs.existsSync(old.file)).toBe(false);
    expect(fs.existsSync(unsignedOld.file)).toBe(false);
    expect(fs.existsSync(recent.file)).toBe(true);

    const row = await prisma.document.findUniqueOrThrow({ where: { id: old.doc.id } });
    expect(row).toMatchObject({ filename: '[PURGED].pdf', signedPdfPath: null, extractedMetadata: '[GDPR_PURGED]' });
    expect(await prisma.auditLog.count({ where: { documentId: old.doc.id, eventType: 'DOCUMENT_PURGED' } })).toBe(1);
    expect((await prisma.document.findUniqueOrThrow({ where: { id: recent.doc.id } })).extractedMetadata).toMatchObject({ DNI: '12345678Z' });
  });

  it('es idempotente: una segunda ejecución no vuelve a purgar ni a auditar', async () => {
    expect(await purgeExpiredDocuments()).toEqual({ purged: 0, failed: 0 });
  });

  it('RETENTION_YEARS cambia el plazo', async () => {
    const d = await makeDoc(yearsAgo(3), yearsAgo(3));
    process.env.RETENTION_YEARS = '2';
    try { expect((await purgeExpiredDocuments()).purged).toBeGreaterThanOrEqual(1); } finally { delete process.env.RETENTION_YEARS; }
    expect(fs.existsSync(d.file)).toBe(false);
  });
});
