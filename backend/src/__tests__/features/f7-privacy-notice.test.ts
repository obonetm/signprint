import '../test-db';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { removeTestDb } from '../test-db';
import { api, deviceTokenOf, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import { sha256Hex } from '../../services/biometric-binding';
import { TsaService } from '../../services/tsa.service';
import type { EvidenceRecord } from '../../services/evidence-sheet';

jest.mock('../../services/tsa.service', () => ({
  TsaService: { flattenAndSignPdf: jest.fn() },
}));
const flatten = TsaService.flattenAndSignPdf as jest.Mock;

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ELEMENTS = [{ tipo: 'firma', valor: PNG, x: 10, y: 10, width: 100, height: 40, pagina: 1 }];
const NOTICE = 'Al firmar se registran la imagen de su firma y la forma en que firma.\nResponsable: Hospital de Prueba.';

/** F7: texto informativo (RGPD art. 13) configurable y registrado en la hoja de evidencias de cada firma. */
describe('F7 · información al interesado antes de firmar', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let nurse: string;
  let it_: string;
  let tablet: string;

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-F7', pin: '3579' });
    await makeUser(t.tenant.id, 'IT', { operatorId: 'IT-F7', pin: '9517' });
    nurse = await sessionFor(t.tenant, t.password, 'ENF-F7', '3579');
    it_ = await sessionFor(t.tenant, t.password, 'IT-F7', '9517');
    tablet = deviceTokenOf(nurse);
  });
  beforeEach(() => {
    flatten.mockReset();
    flatten.mockResolvedValue({ pdf: Buffer.from('%PDF-1.4 firmado'), timestamp: 'STAMPED' });
  });
  afterAll(async () => {
    fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
    await prisma.$disconnect(); removeTestDb();
  });

  const setNotice = (value: string, token = it_) =>
    api().put('/api/settings/signature_privacy_notice').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`).send({ value });

  /** Firma un documento nuevo enviando (o no) el hash del texto mostrado; devuelve el registro que recibió el motor. */
  const signShowing = async (privacyNoticeSha256?: unknown): Promise<EvidenceRecord> => {
    const rel = `${t.tenant.id}/pending/f7-${crypto.randomBytes(4).toString('hex')}.pdf`;
    fs.mkdirSync(path.join(process.cwd(), 'uploads', path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(process.cwd(), 'uploads', rel), MINIMAL_PDF);
    const doc = await prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC', filename: 'f.pdf', pdfFilePath: rel } });
    const claim = await api().post(`/api/documents/${doc.id}/claim`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`).set('X-Device-Token', tablet).send({});
    const res = await api().post(`/api/documents/${doc.id}/sign`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`)
      .set('X-Device-Token', tablet).send({ elements: ELEMENTS, version: claim.body.document.version, privacyNoticeSha256 });
    expect(res.status).toBe(200);
    return flatten.mock.calls[0][6] as EvidenceRecord;
  };

  it('sin texto configurado la hoja lo dice', async () => {
    expect((await signShowing()).privacyNotice).toEqual({ text: null, sha256: null, shownOnTablet: 'not-reported' });
  });

  it('solo IT lo configura; la tablet del profesional lo puede leer', async () => {
    expect((await setNotice(NOTICE, nurse)).status).toBe(403);
    expect((await setNotice(NOTICE)).status).toBe(200);
    const settings = await api().get('/api/settings').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${nurse}`);
    expect(settings.body.signature_privacy_notice.value).toBe(NOTICE);
  });

  it('si la tablet mostró el texto vigente, la hoja recoge el texto y la confirmación', async () => {
    const ev = await signShowing(sha256Hex(NOTICE));
    expect(ev.privacyNotice).toEqual({ text: NOTICE, sha256: sha256Hex(NOTICE), shownOnTablet: 'match' });
  });

  it('si la tablet mostró otra versión, o no lo dice, queda reflejado', async () => {
    expect((await signShowing(sha256Hex('versión anterior'))).privacyNotice.shownOnTablet).toBe('different');
    flatten.mockClear();
    expect((await signShowing()).privacyNotice.shownOnTablet).toBe('not-reported');
    flatten.mockClear();
    expect((await signShowing('no-es-un-hash')).privacyNotice.shownOnTablet).toBe('not-reported');
  });

  it('vaciar el texto lo retira', async () => {
    expect((await setNotice('   ')).status).toBe(200);
    expect((await signShowing(sha256Hex(NOTICE))).privacyNotice).toMatchObject({ text: null, shownOnTablet: 'different' });
  });
});
