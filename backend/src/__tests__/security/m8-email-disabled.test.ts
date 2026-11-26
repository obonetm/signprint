import '../test-db';
import fs from 'fs';
import path from 'path';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, prisma, sessionFor } from '../helpers';

/**
 * M8: el envío de documentos por email está DESACTIVADO de momento (decisión de producto).
 * Sin la función desaparece la fuga del PDF firmado a destinos arbitrarios y el sondeo de la red interna por SMTP.
 * Para reactivarlo: revertir el commit "Elimina el envío de documentos por email" y retomar M8 (roles, destinos, auditoría).
 */
describe('M8 · envío por email desactivado', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

  it('POST /api/documents/:id/email ya no existe (404 JSON) para ningún rol', async () => {
    t = await makeTenant();
    for (const [op, role] of [['IT1', 'IT'], ['ADM1', 'administrative'], ['DOC1', 'doctor'], ['ENF1', 'nurse']]) {
      await makeUser(t.tenant.id, role, { operatorId: op, pin: '1111' });
      const token = await sessionFor(t.tenant, t.password, op, '1111');
      const res = await api().post('/api/documents/cualquier-id/email').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`).send({ email: 'externo@example.com' });
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: 'Recurso no encontrado.' });
    }
  });

  it('no queda código ni dependencia de envío de correo en el backend', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf8'));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(Object.keys(deps).filter(d => /nodemailer/.test(d))).toEqual([]);
    expect(fs.existsSync(path.resolve(__dirname, '../../services/email.service.ts'))).toBe(false);
  });
});
