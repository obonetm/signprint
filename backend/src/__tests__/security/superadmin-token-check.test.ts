import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { JWT_SECRET, SUPERADMIN_JWT_SECRET } from '../../config';
import { JWT_AUDIENCE, JWT_ISSUER, checkSuperAdminToken, verifySuperAdminToken } from '../../lib/auth-session';
import { requireSuperAdmin } from '../../middlewares/require-superadmin';

/**
 * Una sola verificación del token de SuperAdmin (lib/auth-session): la usan requireSuperAdmin y, por verifySuperAdminToken,
 * requireGlobalAdmin, checkRole, device-auth y el socket. Antes requireSuperAdmin repetía jwt.verify con sus propias
 * opciones y podía divergir del resto.
 */
const sign = (payload: object, secret = SUPERADMIN_JWT_SECRET, options: jwt.SignOptions = {}) =>
  jwt.sign(payload, secret, { algorithm: 'HS256', issuer: JWT_ISSUER, audience: JWT_AUDIENCE, expiresIn: '5m', ...options });

const superAdmin = { userId: 'sa-1', role: 'SUPERADMIN', name: 'root' };

describe('checkSuperAdminToken', () => {
  it('acepta un token de SuperAdmin firmado con su secreto', () => {
    const check = checkSuperAdminToken(sign(superAdmin));
    expect(check.status).toBe('ok');
    expect(check.status === 'ok' && check.claims.userId).toBe('sa-1');
    expect(verifySuperAdminToken(sign(superAdmin))?.name).toBe('root');
  });

  it('distingue un token bien firmado sin el rol (wrong-role) de uno no válido (invalid)', () => {
    expect(checkSuperAdminToken(sign({ ...superAdmin, role: 'IT' })).status).toBe('wrong-role');
    expect(checkSuperAdminToken(sign({ role: 'SUPERADMIN' })).status).toBe('wrong-role');
    expect(verifySuperAdminToken(sign({ ...superAdmin, role: 'IT' }))).toBeNull();
  });

  it('rechaza el secreto de los profesionales, otro emisor u otra audiencia, la caducidad y otro algoritmo', () => {
    expect(checkSuperAdminToken(sign(superAdmin, JWT_SECRET)).status).toBe('invalid');
    expect(checkSuperAdminToken(sign(superAdmin, SUPERADMIN_JWT_SECRET, { issuer: 'otro' })).status).toBe('invalid');
    expect(checkSuperAdminToken(sign(superAdmin, SUPERADMIN_JWT_SECRET, { audience: 'otra' })).status).toBe('invalid');
    expect(checkSuperAdminToken(sign(superAdmin, SUPERADMIN_JWT_SECRET, { expiresIn: -10 })).status).toBe('invalid');
    expect(checkSuperAdminToken(sign(superAdmin, SUPERADMIN_JWT_SECRET, { algorithm: 'HS512' })).status).toBe('invalid');
    expect(checkSuperAdminToken('no-es-un-jwt').status).toBe('invalid');
  });
});

describe('requireSuperAdmin responde según la verificación común', () => {
  const app = express();
  app.get('/sa', requireSuperAdmin, (_req, res) => { res.json({ ok: true }); });

  it('401 sin token o con un token no válido', async () => {
    expect((await request(app).get('/sa')).status).toBe(401);
    expect((await request(app).get('/sa').set('Authorization', `Bearer ${sign(superAdmin, JWT_SECRET)}`)).status).toBe(401);
  });

  it('403 con un token bien firmado que no es de SuperAdmin', async () => {
    const res = await request(app).get('/sa').set('Authorization', `Bearer ${sign({ ...superAdmin, role: 'IT' })}`);
    expect(res.status).toBe(403);
  });
});
