import { test, expect } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { agentKeyFor, loginAsIT, type E2ESession } from '../helpers/session';
import { API_BASE, FRONTEND_URL } from '../helpers/env';

/**
 * Panel de IT. Requiere el seed de demostración (SEED_DEMO=true) y el frontend en
 * FRONTEND_URL; la sesión del navegador la prepara auth.setup.ts (IT del departamento por defecto).
 *
 * Antes este archivo usaba una API que ya no existe (login con solo PIN, usuarios con `identifier`/`department`,
 * plantillas con `signatureBoxes`, `GET /api/telemetry`). Ahora sigue la API y la UI actuales.
 */

test.describe('Pilar de Gestión IT: panel de IT', () => {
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
  // D3 (ADR-0009): IT no reclama documentos para firma; los abre en una vista previa que no los bloquea
  test('Test 5: IT abre un documento pendiente en la vista previa sin reclamarlo', async ({ page, request }) => {
    const upload = await request.post(`${API_BASE}/api/documents/upload`, {
      headers: { 'x-tenant-id': session.tenantId, 'x-local-agent-token': await agentKeyFor(request, session.tenantId) },
      multipart: {
        pdf: { name: 'dummy.pdf', mimeType: 'application/pdf', buffer: fs.readFileSync(path.join(__dirname, 'dummy.pdf')) },
        filename: 'Doc-e2esign-vista-previa.pdf',
        originPc: 'TEST-PC',
      },
    });
    expect(upload.status()).toBe(201);
    const id = (await upload.json()).document.id as string;

    await page.goto(FRONTEND_URL);
    await page.locator(`article#doc-card-${id}`).click();
    await expect(page.locator('#document-preview')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#btn-confirm-sign')).toHaveCount(0);

    const claim = await request.post(`${API_BASE}/api/documents/${id}/claim`, { headers: { ...headers(), 'X-Device-Token': session.deviceToken }, data: {} });
    expect(claim.status()).toBe(403);
    const docs = await request.get(`${API_BASE}/api/documents`, { headers: headers() });
    const body = await docs.json();
    const list: Array<{ id: string; status: string }> = Array.isArray(body) ? body : body.documents ?? body.items ?? [];
    expect(list.find(d => d.id === id)?.status).toBe('PENDING');

    await page.locator('#preview-close').click();
    await expect(page.locator(`article#doc-card-${id}`)).toBeVisible();
  });
});
