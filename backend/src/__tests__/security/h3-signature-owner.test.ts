import '../test-db';
import fs from 'fs';
import path from 'path';
import { removeTestDb } from '../test-db';
import { api, deviceTokenOf, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';

// El motor Python no forma parte del test: la firma devuelve un PDF cualquiera
jest.mock('../../services/tsa.service', () => ({
  TsaService: { flattenAndSignPdf: jest.fn().mockResolvedValue({ pdf: Buffer.from('%PDF-1.4 firmado'), timestamp: 'STAMPED' }) },
}));

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ELEMENTS = [{ tipo: 'firma', valor: PNG, x: 10, y: 10, width: 100, height: 40, pagina: 1 }];

/** Regresión de H3 / PoC P13: solo firma quien reclamó el documento. */
describe('H3 · firma por el profesional que reclamó', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let nurse1: string; let nurse2: string; let doctor: string; let itToken: string;
  const dirs: string[] = [];

  const newClaimedDoc = async (claimer: string) => {
    const rel = `${t.tenant.id}/pending/h3-${Math.random().toString(36).slice(2)}.pdf`;
    const full = path.join(process.cwd(), 'uploads', rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, MINIMAL_PDF);
    const doc = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'f.pdf', pdfFilePath: rel } });
    const claim = await api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${claimer}`).set('X-Device-Token', deviceTokenOf(claimer)).send({ tabletId: 'TAB-1' });
    expect(claim.status).toBe(200);
    return { id: doc.id, version: claim.body.document.version as number };
  };
  const sign = (token: string, d: { id: string; version: number }) =>
    api().post(`/api/documents/${d.id}/sign`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`).set('X-Device-Token', deviceTokenOf(token)).send({ elements: ELEMENTS, version: d.version });

  beforeAll(async () => {
    t = await makeTenant();
    for (const [op, role, pin] of [['ENF-1', 'nurse', '1111'], ['ENF-2', 'nurse', '2222'], ['DOC-1', 'doctor', '3333'], ['IT-1', 'IT', '4444']]) {
      await makeUser(t.tenant.id, role, { operatorId: op, pin });
    }
    nurse1 = await sessionFor(t.tenant, t.password, 'ENF-1', '1111');
    nurse2 = await sessionFor(t.tenant, t.password, 'ENF-2', '2222');
    doctor = await sessionFor(t.tenant, t.password, 'DOC-1', '3333');
    itToken = await sessionFor(t.tenant, t.password, 'IT-1', '4444');
    dirs.push(path.join(process.cwd(), 'uploads', t.tenant.id));
  });
  afterAll(async () => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    await prisma.$disconnect(); removeTestDb();
  });

  it('P13: otro enfermero NO puede firmar el documento reclamado por ENF-1', async () => {
    const d = await newClaimedDoc(nurse1);
    const res = await sign(nurse2, d);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/reclamado por otro profesional/i);

    const row = await prisma.document.findUniqueOrThrow({ where: { id: d.id } });
    expect(row.status).toBe('PROCESSING');                 // intacto: sigue bloqueado por ENF-1
    expect(row.lockedByOperatorId).toBe('ENF-1');
    expect(row.signedPdfPath).toBeNull();
  });

  it('quien lo reclamó sí firma y la auditoría lo atribuye a él', async () => {
    const d = await newClaimedDoc(nurse1);
    const res = await sign(nurse1, d);
    expect(res.status).toBe(200);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { documentId: d.id, eventType: 'DOCUMENT_SIGNED' } });
    expect(audit.operatorId).toBe('ENF-1');
  });

  it('un médico tampoco puede firmar el documento de un enfermero', async () => {
    const d = await newClaimedDoc(nurse1);
    expect((await sign(doctor, d)).status).toBe(403);
  });

  it('un IT no puede firmar (la ruta es solo para doctor/nurse)', async () => {
    const d = await newClaimedDoc(nurse1);
    expect((await sign(itToken, d)).status).toBe(403);
  });

  it('tras liberar el documento, otro profesional puede reclamarlo y firmarlo', async () => {
    const d = await newClaimedDoc(nurse1);
    const rel = await api().delete(`/api/documents/${d.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse1}`);
    expect(rel.status).toBe(200);
    const claim = await api().post(`/api/documents/${d.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse2}`).set('X-Device-Token', deviceTokenOf(nurse2)).send({ tabletId: 'TAB-2' });
    expect(claim.status).toBe(200);
    expect((await sign(nurse2, { id: d.id, version: claim.body.document.version })).status).toBe(200);
  });

  it('el reclamo ignora el operatorId del cuerpo: se toma del token (no se puede suplantar)', async () => {
    const rel = `${t.tenant.id}/pending/h3-spoof.pdf`;
    fs.mkdirSync(path.join(process.cwd(), 'uploads', t.tenant.id, 'pending'), { recursive: true });
    fs.writeFileSync(path.join(process.cwd(), 'uploads', rel), MINIMAL_PDF);
    const doc = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'f.pdf', pdfFilePath: rel } });
    await api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse2}`).set('X-Device-Token', deviceTokenOf(nurse2)).send({ tabletId: 'T', operatorId: 'ENF-1' });
    expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).lockedByOperatorId).toBe('ENF-2');
  });
});
