import '../test-db';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, prisma, sessionFor } from '../helpers';
import { encryptString } from '../../utils/crypto';
import { settingContext } from '../../services/settings-security';

/**
 * Regresión de H2 / PoC P8: ningún secreto de ajustes sale por la API.
 * El envío por email está desactivado: las claves smtp_* ya no son escribibles, pero pueden quedar filas
 * de instalaciones anteriores (con la contraseña en claro o cifrada) y deben seguir enmascaradas.
 */
describe('H2 · secretos en los ajustes', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let itToken: string; let nurse: string;
  const SMTP_PASS = 'SmtpPassw0rd!';

  const put = (token: string, key: string, value: string) =>
    api().put(`/api/settings/${key}`).set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`).send({ value });
  const list = (token: string) => api().get('/api/settings').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`);
  const seed = (key: string, value: string) =>
    prisma.setting.upsert({ where: { tenantId_key: { tenantId: t.tenant.id, key } }, update: { value }, create: { tenantId: t.tenant.id, key, value } });

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'IT', { operatorId: 'IT1', pin: '1111' });
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'N1', pin: '2222' });
    itToken = await sessionFor(t.tenant, t.password, 'IT1', '1111');
    nurse = await sessionFor(t.tenant, t.password, 'N1', '2222');
  });
  afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

  it('P8: GET /api/settings enmascara los secretos incluso para IT', async () => {
    await seed('smtp_host', 'smtp.hospital.local');
    await seed('smtp_pass', encryptString(SMTP_PASS, settingContext('smtp_pass', t.tenant.id)));
    await seed('p12_password', encryptString('p12-secreto', settingContext('p12_password', t.tenant.id)));

    const res = await list(itToken);
    expect(res.status).toBe(200);
    expect(res.body.smtp_host.value).toBe('smtp.hospital.local');
    expect(res.body.smtp_pass).toMatchObject({ value: '', configured: true });
    expect(res.body.p12_password).toMatchObject({ value: '', configured: true });
    expect(JSON.stringify(res.body)).not.toContain(SMTP_PASS);
    expect(JSON.stringify(res.body)).not.toMatch(/enc1:|v2\./);
  });

  it('un valor antiguo guardado en claro también se enmascara', async () => {
    await seed('smtp_pass', 'legacy-en-claro');
    const res = await list(itToken);
    expect(res.body.smtp_pass).toMatchObject({ value: '', configured: true });
    expect(JSON.stringify(res.body)).not.toContain('legacy-en-claro');
  });

  it('P8: un enfermero solo ve los ajustes públicos (nada de SMTP, impresora ni secretos)', async () => {
    await put(itToken, 'center_name', 'Centro de Prueba');
    const res = await list(nurse);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(['center_name']);
    expect(JSON.stringify(res.body)).not.toContain(SMTP_PASS);
  });

  it('IT puede cambiar los ajustes permitidos (nombre del centro e impresora)', async () => {
    expect((await put(itToken, 'printer_name', 'HP-Planta1')).status).toBe(200);
    expect((await list(itToken)).body.printer_name.value).toBe('HP-Planta1');
  });

  it('solo se aceptan claves de la lista blanca: ni secretos, ni SMTP (envío por email desactivado), ni inventadas', async () => {
    for (const key of ['p12_password', 'agent_key_hash', 'smtp_host', 'smtp_port', 'smtp_user', 'smtp_pass', 'smtp_from', 'cualquier_cosa']) {
      expect((await put(itToken, key, 'x')).status).toBe(400);
    }
  });

  it('un enfermero no puede modificar ajustes', async () => {
    expect((await put(nurse, 'printer_name', 'evil')).status).toBe(403);
  });
});
