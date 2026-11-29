import { test, expect } from '@playwright/test';
import { agentKeyFor } from '../helpers/session';
import { API_BASE, FRONTEND_URL, IT_OPERATOR, IT_PIN, TENANT_PASSWORD, TENANT_SLUG } from '../helpers/env';
import fs from 'fs';
import path from 'path';

import { PinPadPage } from '../pages/PinPad.page';
import { SignaturePage } from '../pages/Signature.page';


test.describe('Pilar de Seguridad: Auth & PinPad', () => {

  test.describe('Bloqueo Perimetral', () => {
    test('Test 1: Bloqueo perimetral a rutas administrativas', async ({ browser }) => {
      // Intentamos entrar directamente al Dashboard de Administración sin estar logueados
      const context = await browser.newContext({ storageState: undefined });
      const cleanPage = await context.newPage();
      await cleanPage.goto(`${FRONTEND_URL}/admin`);
      
      // Comprobamos que se muestra el login del departamento
      await expect(cleanPage.getByRole('heading', { name: /ClinicSign/i })).toBeVisible();
    });
  });

  test.describe('Protección contra fuerza bruta', () => {
    // B3: para recuperar la tablet tras el turno del firmante hace falta el PIN del profesional
    test('Test 2: Un PIN incorrecto no desbloquea la tablet en modo firmante', async ({ page, request }) => {
      const tRes = await request.get(`${API_BASE}/api/tenants/default`);
      const tId = (await tRes.json()).id;
      const uploadRes = await request.post(`${API_BASE}/api/documents/upload`, {
        headers: { 'x-tenant-id': tId, 'x-local-agent-token': await agentKeyFor(request, tId) },
        multipart: {
          pdf: { name: 'dummy.pdf', mimeType: 'application/pdf', buffer: fs.readFileSync(path.join(__dirname, 'dummy.pdf')) },
          filename: 'Doc-e2esign-pin.pdf',
          originPc: 'TEST-PC'
        }
      });
      expect(uploadRes.status()).toBe(201);
      const testDocId = (await uploadRes.json()).document.id;

      await page.goto(FRONTEND_URL);
      const docCardLocator = page.locator(`article#doc-card-${testDocId}`);
      await expect(docCardLocator).toBeVisible({ timeout: 10000 });
      await docCardLocator.click();

      const signature = new SignaturePage(page);
      await signature.handOverTo('PATIENT', 'Paciente de Prueba');
      await signature.drawSignature();
      await page.locator('#btn-finish-turn').click();
      await page.locator('#btn-unlock-handoff').click();

      const pinPad = new PinPadPage(page);
      await pinPad.enterPin('9999');
      await page.getByRole('button', { name: 'Aceptar' }).click();
      await expect(page.getByText(/PIN incorrecto/i)).toBeVisible();
      // La tablet sigue bloqueada: ni el editor del profesional ni la salida del documento
      await expect(page.getByRole('heading', { name: 'Recuperar la tablet' })).toBeVisible();
      await expect(page.locator('#editor-close')).toHaveCount(0);
    });
  });


  test('Test 3: Login de Administrador IT API', async ({ request }) => {
    const tenantRes = await request.post(`${API_BASE}/api/tenants/login`, {
      data: { slug: TENANT_SLUG, password: TENANT_PASSWORD }
    });
    expect(tenantRes.status()).toBe(200);
    const tenantData = await tenantRes.json();
    expect(tenantData).toHaveProperty('id');

    const response = await request.post(`${API_BASE}/api/users/login`, {
      data: { operatorId: IT_OPERATOR, pin: IT_PIN },
      headers: { 'x-tenant-id': tenantData.id, 'x-device-token': tenantData.deviceToken }
    });
    
    expect(response.status()).toBe(200);
    const data = await response.json();
    expect(data).toHaveProperty('token');
    expect(data.user).toHaveProperty('role', 'IT');
  });

});
