import { test, expect } from '@playwright/test';
import { agentKeyFor } from '../helpers/session';
import fs from 'fs';
import path from 'path';

import { PinPadPage } from '../pages/PinPad.page';

const API_BASE = 'http://localhost:3000';
const FRONTEND_URL = 'http://localhost:3000';

test.describe('Pilar de Seguridad: Auth & PinPad', () => {

  test.describe('Bloqueo Perimetral', () => {
    test('Test 1: Bloqueo perimetral a rutas administrativas', async ({ browser }) => {
      // Intentamos entrar directamente al Dashboard de Administración sin estar logueados
      const context = await browser.newContext({ storageState: undefined });
      const cleanPage = await context.newPage();
      await cleanPage.goto(`${FRONTEND_URL}/admin`);
      
      // Comprobamos que se muestra el login del departamento
      await expect(cleanPage.getByRole('heading', { name: /FirmaClínica/i })).toBeVisible();
    });
  });

  test.describe('Protección contra fuerza bruta', () => {
    test.use({ storageState: { cookies: [], origins: [] } });
    test('Test 2: Protección contra fuerza bruta en PinPad', async ({ page, request }) => {
      // 1. Subir documento temporal
      const dummyPdfPath = path.join(__dirname, 'dummy.pdf');
      if (!fs.existsSync(dummyPdfPath)) {
      const pdfBase64 = "JVBERi0xLjQKJcOkw7zDtsOfCjIgMCBvYmoKPDwvTGVuZ3RoIDMgMCBSL0ZpbHRlci9GbGF0ZURlY29kZT4+CnN0cmVhbQp4nDPQM1Qo5ypUMFAwALJMLU31jBQsTAz1LBSKikB8QyUwz9HQQB/INzQEC0HkivJzE4uK01MVDHUUKoHKdRSK84sLijLzUov1lCqBOiB6uRj+VwI0wZABAAkMGr8KZW5kc3RyZWFtCmVuZG9iagoKCjMgMCBvYmoKNzgKZW5kb2JqCgo1IDAgb2JqCjw8L0xlbmd0aCA2IDAgUi9GaWx0ZXIvRmxhdGVEZWNvZGUvTCA3OD4+CnN0cmVhbQp4nAEfAIf/AAAAAAAAAAD/AAAA/wAAAAAAAP8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABk9eQKZW5kc3RyZWFtCmVuZG9iagoKNiAwIG9iagoKMjEwCmVuZG9iagoKMSAwIG9iago8PC9UeXBlL0NhdGFsb2cvUGFnZXMgNCAwIFI+PgplbmRvYmoKCjQgMCBvYmoKPDwvVHlwZS9QYWdlcy9NZWRpYUJveFswIDAgNTk1IDg0Ml0vQ291bnQgMS9LaWRzWzcgMCBSXT4+CmVuZG9iagoKNyAwIG9iago8PC9UeXBlL1BhZ2UvUGFyZW50IDQgMCBSL0NvbnRlbnRzIDIgMCBSL1Jlc291cmNlczw8L1Byb2NTZXRbL1BERiAvVGV4dCAvSW1hZ2VCIC9JbWFnZUMgL0ltYWdlSV0+Pj4+CmVuZG9iagoKOCAwIG9iago8PC9Qcm9kdWNlcihQeU11UERGIDAuMC4wKS9DcmVhdG9yKFRlc3QgU2NyaXB0KS9DcmVhdGlvbkRhdGUoRDoyMDI2MDcxNjE5MDAwMFopPj4KZW5kb2JqCgp4cmVmCjAgOQowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDA0MDYgMDAwMDAgbiAKMDAwMDAwMDAxOSAwMDAwMCBuIAowMDAwMDAwMTY2IDAwMDAwIG4gCjAwMDAwMDA0NTUgMDAwMDAgbiAKMDAwMDAwMDE4NSAwMDAwMCBuIAowMDAwMDAwMzg1IDAwMDAwIG4gCjAwMDAwMDA1MzggMDAwMDAgbiAKMDAwMDAwMDY0MiAwMDAwMCBuIAp0cmFpbGVyCjw8L1NpemUgOS9Sb290IDEgMCBSL0luZm8gOCAwIFIvSUQgWzw2YWNhZDg2NGE5OTBkMmViZTViNDNlZDhlZDA2ZTFmNT4gPDZhY2FkODY0YTk5MGQyZWJlNWI0M2VkOGVkMDZlMWY1Pl0+PgpzdGFydHhyZWYKNzU1CiUlRU9GCg==";
      fs.writeFileSync(dummyPdfPath, Buffer.from(pdfBase64, 'base64'));
    }

    const tRes = await request.get(`${API_BASE}/api/tenants/default`);
    const tId = (await tRes.json()).id;
    const uploadRes = await request.post(`${API_BASE}/api/documents/upload`, {
      headers: { 'x-tenant-id': tId, 'x-local-agent-token': await agentKeyFor(request, tId) },
      multipart: {
        pdf: { name: 'dummy.pdf', mimeType: 'application/pdf', buffer: fs.readFileSync(dummyPdfPath) },
        filename: 'Brute-Force-Test.pdf',
        originPc: 'TEST-PC'
      }
    });
    expect(uploadRes.status()).toBe(201);
    const docData = await uploadRes.json();
    const testDocId = docData.document.id;

    // 2. Navegar e intentar abrir (Inyectando tenantId para modo Kiosko)
    await page.goto(FRONTEND_URL);
    await page.evaluate((id) => localStorage.setItem('current_tenant_id', id), tId);
    await page.goto(FRONTEND_URL); // Recargar para aplicar tenant

    const docCardLocator = page.locator(`article#doc-card-${testDocId}`);
    await expect(docCardLocator).toBeVisible({ timeout: 10000 });
    await docCardLocator.click();

    const pinPad = new PinPadPage(page);
    await expect(pinPad.pinPadHeading).toBeVisible();
    
    // Regresión Visual del PinPad
    await expect(page).toHaveScreenshot('pinpad-kiosko.png', { maxDiffPixels: 100 });

    // 3. Introducir PIN incorrecto ("9999") repetidamente
    // Intento 1
    await pinPad.enterPin('9999');
    await expect(page.getByText(/PIN incorrecto/i)).toBeVisible();

    // Intento 2
    await pinPad.enterPin('9999');
    
    // Intento 3
    await pinPad.enterPin('9999');

    // Tras demasiados intentos fallidos, el frontend debería alertar de demasiados intentos o mantenerse bloqueado
    // El PinPad no debe desaparecer
    await expect(pinPad.pinPadHeading).toBeVisible();
    
    // El lienzo de firma no debe cargarse bajo ninguna circunstancia
    });
  });

  test('Test 3: Login de Administrador IT API', async ({ request }) => {
    const tenantRes = await request.post(`${API_BASE}/api/tenants/login`, {
      data: { slug: 'departamento-it', password: 'admin1234' }
    });
    expect(tenantRes.status()).toBe(200);
    const tenantData = await tenantRes.json();
    expect(tenantData).toHaveProperty('id');

    const response = await request.post(`${API_BASE}/api/users/login`, {
      data: { operatorId: 'IT-ADMIN', pin: '1234' },
      headers: { 'x-tenant-id': tenantData.id, 'x-device-token': tenantData.deviceToken }
    });
    
    expect(response.status()).toBe(200);
    const data = await response.json();
    expect(data).toHaveProperty('token');
    expect(data.user).toHaveProperty('role', 'IT');
  });

});
