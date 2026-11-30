import '../test-db';
import fs from 'fs';
import path from 'path';
import jwt from 'jsonwebtoken';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor } from '../helpers';
import type { DocumentStatus } from '../../constants';
import { JWT_AUDIENCE, JWT_ISSUER } from '../../lib/auth-session';
import { isRecentAuthentication, PIN_STEP_UP_SECONDS, REQUIRE_PIN_SIGNED_DOCS_SETTING } from '../../services/signed-docs-pin';

/**
 * SEC-7: «Solicitar PIN al ver documentos firmados» lo valida el servidor. Antes era una preferencia
 * de cada tablet (localStorage) y bastaba con no pedir el PIN en el cliente para saltárselo.
 */
const UPLOADS = path.join(process.cwd(), 'uploads');

describe('SEC-7 · PIN para ver documentos firmados', () => {
  let tenant: { id: string; slug: string };
  let password: string;
  let itUser: { id: string; operatorId: string; tokenVersion: number };
  let itPin: string;
  let nurseToken: string;
  let freshToken: string;
  let oldToken: string;
  const created: string[] = [];

  const auth = (token: string) => <T extends { set: (k: string, v: string) => T }>(r: T) =>
    r.set('X-Tenant-Id', tenant.id).set('Authorization', `Bearer ${token}`);

  /**
   * Sesión válida emitida hace 10 minutos: no se acaba de autenticar. ADR-0018: la administración del departamento es
   * el SuperAdmin (el «IT» de la prueba, ver helpers), así que es su token; volver a autenticarse es iniciar sesión.
   */
  const tokenIssuedMinutesAgo = (minutes: number) => jwt.sign(
    { userId: itUser.id, role: 'SUPERADMIN', name: itUser.operatorId, iat: Math.floor(Date.now() / 1000) - minutes * 60 },
    process.env.SUPERADMIN_JWT_SECRET!, { expiresIn: '4h', issuer: JWT_ISSUER, audience: JWT_AUDIENCE },
  );

  const makeDocument = async (status: DocumentStatus) => {
    const rel = `sec7-${Date.now()}-${created.length}.pdf`;
    fs.mkdirSync(UPLOADS, { recursive: true });
    fs.writeFileSync(path.join(UPLOADS, rel), MINIMAL_PDF);
    created.push(rel);
    const doc = await prisma.document.create({
      data: { tenantId: tenant.id, originPc: 'PC-1', filename: 'consentimiento.pdf', status,
        ...(status === 'COMPLETED' ? { signedPdfPath: rel } : { pdfFilePath: rel }) },
    });
    return doc.id;
  };

  const setRequirePin = (value: string, token = freshToken) =>
    auth(token)(api().put(`/api/settings/${REQUIRE_PIN_SIGNED_DOCS_SETTING}`)).send({ value });

  beforeAll(async () => {
    const t = await makeTenant();
    tenant = t.tenant;
    password = t.password;
    const u = await makeUser(tenant.id, 'IT');
    itUser = u.user;
    itPin = u.pin;
    freshToken = await sessionFor(tenant, password, itUser.operatorId, itPin);
    oldToken = tokenIssuedMinutesAgo(10);
    const n = await makeUser(tenant.id, 'nurse');
    nurseToken = await sessionFor(tenant, password, n.user.operatorId, n.pin);
  });
  afterAll(async () => {
    for (const rel of created) fs.rmSync(path.join(UPLOADS, rel), { force: true });
    await prisma.$disconnect();
    removeTestDb();
  });

  it('sin el ajuste, una sesión antigua descarga el documento firmado (comportamiento por defecto)', async () => {
    const id = await makeDocument('COMPLETED');
    expect((await auth(oldToken)(api().get(`/api/documents/${id}/download`))).status).toBe(200);
  });

  it('solo IT cambia el ajuste, con valor "true" o "false"; cualquier rol lo ve', async () => {
    expect((await setRequirePin('true', nurseToken)).status).toBe(403);
    expect((await setRequirePin('si')).status).toBe(400);
    expect((await setRequirePin('true')).status).toBe(200);
    const res = await auth(nurseToken)(api().get('/api/settings'));
    expect(res.body[REQUIRE_PIN_SIGNED_DOCS_SETTING]?.value).toBe('true');
  });

  it('con el ajuste, descargar un firmado con una sesión antigua da 403 PIN_REQUIRED; tras el PIN, 200', async () => {
    await setRequirePin('true');
    const id = await makeDocument('COMPLETED');
    const denied = await auth(oldToken)(api().get(`/api/documents/${id}/download`));
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('PIN_REQUIRED');
    const pinToken = await sessionFor(tenant, password, itUser.operatorId, itPin);
    expect((await auth(pinToken)(api().get(`/api/documents/${id}/download`))).status).toBe(200);
  });

  it('un documento firmado no se puede eliminar, con o sin PIN (plazo de conservación)', async () => {
    await setRequirePin('true');
    const id = await makeDocument('COMPLETED');
    expect((await auth(oldToken)(api().delete(`/api/documents/${id}`))).status).toBe(409);
    const pinToken = await sessionFor(tenant, password, itUser.operatorId, itPin);
    expect((await auth(pinToken)(api().delete(`/api/documents/${id}`))).status).toBe(409);
    expect((await prisma.document.findUnique({ where: { id } }))?.status).toBe('COMPLETED');
  });

  it('cancelar un documento pendiente no pide el PIN', async () => {
    await setRequirePin('true');
    const id = await makeDocument('PENDING');
    expect((await auth(oldToken)(api().delete(`/api/documents/${id}`))).status).toBe(200);
  });

  it('el PDF original de un documento pendiente se sigue descargando sin PIN (lo usa el editor de firma)', async () => {
    await setRequirePin('true');
    const id = await makeDocument('PENDING');
    expect((await auth(oldToken)(api().get(`/api/documents/${id}/download`))).status).toBe(200);
  });

  it('un documento de otro departamento sigue dando 404, no PIN_REQUIRED', async () => {
    await setRequirePin('true');
    const other = await makeTenant();
    const foreign = await prisma.document.create({ data: { tenantId: other.tenant.id, originPc: 'PC', filename: 'x.pdf', status: 'COMPLETED', signedPdfPath: 'nada.pdf' } });
    expect((await auth(oldToken)(api().get(`/api/documents/${foreign.id}/download`))).status).toBe(404);
  });

  it('isRecentAuthentication: sin iat o pasado el plazo no cuenta como reciente', () => {
    const now = Date.now();
    const sec = Math.floor(now / 1000);
    expect(isRecentAuthentication(undefined, now)).toBe(false);
    expect(isRecentAuthentication(sec - 10, now)).toBe(true);
    expect(isRecentAuthentication(sec - PIN_STEP_UP_SECONDS - 1, now)).toBe(false);
    expect(isRecentAuthentication(sec + 3600, now)).toBe(false);
  });
});
