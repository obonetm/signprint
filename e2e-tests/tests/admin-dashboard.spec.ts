import { test, expect } from '@playwright/test';
import { loginAsIT, type E2ESession } from '../helpers/session';

/**
 * Panel de administración (IT). Requiere el seed de demostración (SEED_DEMO=true) y el frontend en
 * FRONTEND_URL; la sesión del navegador la prepara auth.setup.ts (IT del departamento por defecto).
 *
 * Antes este archivo usaba una API que ya no existe (login con solo PIN, usuarios con `identifier`/`department`,
 * plantillas con `signatureBoxes`, `GET /api/telemetry`). Ahora sigue la API y la UI actuales.
 */
const API_BASE = process.env.E2E_API_BASE || 'http://localhost:3000';
const FRONTEND_URL = process.env.E2E_FRONTEND_URL || 'http://localhost:3000';

test.describe('Pilar de Gestión IT: Admin Dashboard', () => {
  let session: E2ESession;
  const headers = () => ({ 'X-Tenant-Id': session.tenantId, Authorization: `Bearer ${session.itToken}` });

  test.beforeAll(async ({ request }) => {
    session = await loginAsIT(request);
  });

  test('Test 1: IT da de alta un profesional (doctor) y aparece en la lista del departamento', async ({ request }) => {
    const operatorId = `DOC-E2E-${Date.now()}`;
    const created = await request.post(`${API_BASE}/api/users`, {
      headers: headers(),
      data: { operatorId, name: 'Dr. Roberto E2E', role: 'doctor', pin: '2233' },
    });
    expect(created.status()).toBe(201);
    const user = await created.json();
    expect(user).toHaveProperty('id');
    expect(user.name).toBe('Dr. Roberto E2E');
    expect(user).not.toHaveProperty('pin'); // el hash del PIN nunca sale por la API

    const list = await request.get(`${API_BASE}/api/users`, { headers: headers() });
    expect(list.ok()).toBeTruthy();
    expect((await list.json()).some((u: { operatorId: string }) => u.operatorId === operatorId)).toBeTruthy();

    // Limpieza: no deja usuarios de prueba en la BD de demo
    await request.delete(`${API_BASE}/api/users/${user.id}`, { headers: headers() });
  });

  test('Test 2: IT crea una plantilla con un recuadro de firma', async ({ request }) => {
    // Formato del editor de plantillas (B2 valida id, tipo, posición y página al guardar)
    const schema = [{ id: 'firma-paciente', type: 'firma', x: 100, y: 500, width: 200, height: 100, page: 1, label: 'Paciente' }];
    const created = await request.post(`${API_BASE}/api/templates`, {
      headers: headers(),
      multipart: {
        name: `Consentimiento Anestesia E2E ${Date.now()}`,
        schemaJson: JSON.stringify(schema),
        keywords: 'anestesia,consentimiento,e2e',
      },
    });
    expect(created.status()).toBe(201);
    const template = await created.json();
    expect(template).toHaveProperty('id');
    expect(JSON.parse(template.schemaJson)).toHaveLength(1);

    await request.delete(`${API_BASE}/api/templates/${template.id}`, { headers: headers() });
  });

  test('Test 3: IT consulta el registro de auditoría y su integridad', async ({ request }) => {
    const logs = await request.get(`${API_BASE}/api/audit?pageSize=10`, { headers: headers() });
    expect(logs.ok()).toBeTruthy();
    const body = await logs.json();
    expect(Array.isArray(body.items)).toBeTruthy();
    expect(typeof body.total).toBe('number');

    const verify = await request.get(`${API_BASE}/api/audit/verify`, { headers: headers() });
    expect(verify.ok()).toBeTruthy();
  });

  test('Test 4: la pantalla de Configuración muestra las pestañas de IT', async ({ page }) => {
    await page.goto(FRONTEND_URL);
    await page.getByTitle('Configuración').click();
    await expect(page.getByRole('heading', { name: 'Configuración' })).toBeVisible();
    for (const tab of ['Seguridad y Firma', 'Usuarios', 'Departamentos', 'Auditoría']) {
      await expect(page.getByRole('button', { name: tab })).toBeVisible();
    }
    await page.getByRole('button', { name: 'Seguridad y Firma' }).click();
    await expect(page.getByRole('heading', { name: 'Certificado de Firma Digital' })).toBeVisible();
  });
});
