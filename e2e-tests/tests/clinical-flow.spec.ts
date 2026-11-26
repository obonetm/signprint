import { test, expect } from '@playwright/test';
import { agentKeyFor } from '../helpers/session';
import fs from 'fs';
import path from 'path';

// Configuraciones globales para la prueba
const API_BASE = 'http://localhost:3000';
const FRONTEND_URL = 'http://localhost:3000'; // Asumiendo que Vite corre aquí

test.describe('Flujo Clínico End-to-End', () => {

  let documentId: string;

  // Test 1: API Contingencia - Subida de PDF sin regla/template
  test('Test 1 (API - Contingencia): Debe subir un PDF huérfano (templateId null)', async ({ request }) => {
    // Creamos un PDF temporal mínimo en memoria/disco para el test
    const dummyPdfPath = path.join(__dirname, 'dummy.pdf');
    if (!fs.existsSync(dummyPdfPath)) {
      // PDF base64 simplificado
      const pdfBase64 = "JVBERi0xLjQKJcOkw7zDtsOfCjIgMCBvYmoKPDwvTGVuZ3RoIDMgMCBSL0ZpbHRlci9GbGF0ZURlY29kZT4+CnN0cmVhbQp4nDPQM1Qo5ypUMFAwALJMLU31jBQsTAz1LBSKikB8QyUwz9HQQB/INzQEC0HkivJzE4uK01MVDHUUKoHKdRSK84sLijLzUov1lCqBOiB6uRj+VwI0wZABAAkMGr8KZW5kc3RyZWFtCmVuZG9iagoKCjMgMCBvYmoKNzgKZW5kb2JqCgo1IDAgb2JqCjw8L0xlbmd0aCA2IDAgUi9GaWx0ZXIvRmxhdGVEZWNvZGUvTCA3OD4+CnN0cmVhbQp4nAEfAIf/AAAAAAAAAAD/AAAA/wAAAAAAAP8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABk9eQKZW5kc3RyZWFtCmVuZG9iagoKNiAwIG9iagoKMjEwCmVuZG9iagoKMSAwIG9iago8PC9UeXBlL0NhdGFsb2cvUGFnZXMgNCAwIFI+PgplbmRvYmoKCjQgMCBvYmoKPDwvVHlwZS9QYWdlcy9NZWRpYUJveFswIDAgNTk1IDg0Ml0vQ291bnQgMS9LaWRzWzcgMCBSXT4+CmVuZG9iagoKNyAwIG9iago8PC9UeXBlL1BhZ2UvUGFyZW50IDQgMCBSL0NvbnRlbnRzIDIgMCBSL1Jlc291cmNlczw8L1Byb2NTZXRbL1BERiAvVGV4dCAvSW1hZ2VCIC9JbWFnZUMgL0ltYWdlSV0+Pj4+CmVuZG9iagoKOCAwIG9iago8PC9Qcm9kdWNlcihQeU11UERGIDAuMC4wKS9DcmVhdG9yKFRlc3QgU2NyaXB0KS9DcmVhdGlvbkRhdGUoRDoyMDI2MDcxNjE5MDAwMFopPj4KZW5kb2JqCgp4cmVmCjAgOQowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDA0MDYgMDAwMDAgbiAKMDAwMDAwMDAxOSAwMDAwMCBuIAowMDAwMDAwMTY2IDAwMDAwIG4gCjAwMDAwMDA0NTUgMDAwMDAgbiAKMDAwMDAwMDE4NSAwMDAwMCBuIAowMDAwMDAwMzg1IDAwMDAwIG4gCjAwMDAwMDA1MzggMDAwMDAgbiAKMDAwMDAwMDY0MiAwMDAwMCBuIAp0cmFpbGVyCjw8L1NpemUgOS9Sb290IDEgMCBSL0luZm8gOCAwIFIvSUQgWzw2YWNhZDg2NGE5OTBkMmViZTViNDNlZDhlZDA2ZTFmNT4gPDZhY2FkODY0YTk5MGQyZWJlNWI0M2VkOGVkMDZlMWY1Pl0+PgpzdGFydHhyZWYKNzU1CiUlRU9GCg==";
      fs.writeFileSync(dummyPdfPath, Buffer.from(pdfBase64, 'base64'));
    }

    const tRes = await request.get(`${API_BASE}/api/tenants/default`);
    const tId = (await tRes.json()).id;
    const response = await request.post(`${API_BASE}/api/documents/upload`, {
      headers: { 'x-tenant-id': tId, 'x-local-agent-token': await agentKeyFor(request, tId) },
      multipart: {
        pdf: {
          name: 'dummy.pdf',
          mimeType: 'application/pdf',
          buffer: fs.readFileSync(dummyPdfPath)
        },
        filename: 'Documento-Desconocido.pdf',
        originPc: 'TEST-PC'
      }
    });

    // Verificamos respuesta exitosa
    expect(response.ok()).toBeTruthy();
    expect(response.status()).toBe(201);

    const data = await response.json();
    
    // Verificamos que se crea correctamente pero NO se le asigna plantilla (Fallback manual requerido)
    expect(data.document).toBeDefined();
    expect(data.document.templateId).toBeNull();
    expect(data.document.filename).toBe('Documento-Desconocido.pdf');

    // Guardamos el ID para las siguientes pruebas
    documentId = data.document.id;
  });

  test.describe('Seguridad del Kiosco y Flujo de Firma', () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    // Test 2: UI Seguridad del Kiosco - Aparición del PinPad
    test('Test 2 (UI - Seguridad del Kiosco): Al clicar un documento se bloquea con el PinPad', async ({ page, request }) => {
    // Para simplificar el entorno E2E, pasamos la validación de contingencia
    // Forzamos un templateId simulado llamando a la BD o simplemente asumiendo que un doc de otra prueba sí tiene template.
    // Como el anterior tiene templateId null, disparará FallbackModal. Para el Test 2, podemos evaluar el FallbackModal,
    // o subir un documento que SÍ tenga template.
    // El documento se asociará automáticamente a la plantilla "E2E Template" creada en seed.ts
    // gracias a la palabra clave "Consentimiento-E2E" en su nombre.
    
    const dummyPdfPath = path.join(__dirname, 'dummy.pdf');
    const tRes = await request.get(`${API_BASE}/api/tenants/default`);
    const tId = (await tRes.json()).id;
    const uploadRes = await page.request.post(`${API_BASE}/api/documents/upload`, {
      headers: { 'x-tenant-id': tId, 'x-local-agent-token': await agentKeyFor(request, tId) },
      multipart: {
        pdf: { name: 'dummy.pdf', mimeType: 'application/pdf', buffer: fs.readFileSync(dummyPdfPath) },
        filename: 'Consentimiento-E2E.pdf',
        originPc: 'TEST-PC'
      }
    });
    const docData = await uploadRes.json();
    const testDocId = docData.document.id;

    // 2. Navegar e intentar abrir (Inyectando tenantId para modo Kiosko)
    page.on('console', msg => console.log(`[Browser Test 2] ${msg.type()}: ${msg.text()}`));
    await page.goto(FRONTEND_URL);
    await page.evaluate((id) => localStorage.setItem('current_tenant_id', id), tId);
    await page.goto(FRONTEND_URL);

    // Esperar a que cargue la lista (socket.io o fetch inicial)
    const docCardLocator = page.locator(`article#doc-card-${testDocId}`);
    // DEBUG: Ver qué hay en el DOM y localStorage
    const localStore = await page.evaluate(() => JSON.stringify(localStorage));
    console.log('LOCALSTORAGE:', localStore);

    await expect(docCardLocator).toBeVisible({ timeout: 10000 });

    // Hacemos clic en el documento
    await docCardLocator.click();

    // DEBUG: Tomar un pantallazo para ver qué ha pasado
    await page.screenshot({ path: 'test-results/debug-test2.png' });

    const pinPadHeading = page.getByRole('heading', { name: /Identificación/i });
    await expect(pinPadHeading).toBeVisible();
    
    // Verificamos que no se ha renderizado el editor de PDF todavía
    const signatureCanvas = page.locator('#signature-canvas');
    await expect(signatureCanvas).not.toBeVisible();
  });

  // Test 3: UI Flujo de Firma - PIN correcto abre el editor
  test('Test 3 (UI - Flujo de Firma): Ingresar PIN correcto abre el DocumentEditor', async ({ page, request }) => {
    // 1. Repetir setup rápido del Test 2 (en Playwright los tests pueden correr en contextos separados)
    const dummyPdfPath = path.join(__dirname, 'dummy.pdf');
    const tRes = await request.get(`${API_BASE}/api/tenants/default`);
    const tId = (await tRes.json()).id;
    const uploadRes = await page.request.post(`${API_BASE}/api/documents/upload`, {
      headers: { 'x-tenant-id': tId, 'x-local-agent-token': await agentKeyFor(request, tId) },
      multipart: {
        pdf: { name: 'dummy.pdf', mimeType: 'application/pdf', buffer: fs.readFileSync(dummyPdfPath) },
        filename: 'Consentimiento-Firma.pdf',
        originPc: 'TEST-PC'
      }
    });
    const docData = await uploadRes.json();
    const testDocId = docData.document.id;

    // 1. Inyectar tenantId y seleccionar el documento
    page.on('console', msg => console.log(`[Browser Test 3] ${msg.type()}: ${msg.text()}`));
    await page.goto(FRONTEND_URL);
    await page.evaluate((id) => localStorage.setItem('current_tenant_id', id), tId);
    await page.goto(FRONTEND_URL);

    const docCardLocator = page.locator(`article#doc-card-${testDocId}`);
    await expect(docCardLocator).toBeVisible({ timeout: 10000 });
    await docCardLocator.click();

    // 2. Simular pulsación del PIN estático '1234'
    const btn1 = page.getByRole('button', { name: '1', exact: true });
    const btn2 = page.getByRole('button', { name: '2', exact: true });
    const btn3 = page.getByRole('button', { name: '3', exact: true });
    const btn4 = page.getByRole('button', { name: '4', exact: true });

    await expect(btn1).toBeVisible();
    await btn1.click();
    await btn2.click();
    await btn3.click();
    await btn4.click();

    // 3. Verificar que el PinPad desaparece (autorizado)
    const pinPadHeading = page.getByRole('heading', { name: /Identificación de Operador/i });
    await expect(pinPadHeading).toBeHidden();

    // 4. Verificar que se ha cargado el DocumentEditor
    const signatureCanvas = page.locator('#signature-canvas');
    await expect(signatureCanvas).toBeVisible({ timeout: 5000 });
    
    // Verificamos el botón de confirmar
    const confirmBtn = page.locator('#btn-confirm-sign');
    await expect(confirmBtn).toBeVisible();
    await expect(confirmBtn).toBeDisabled(); // Inicialmente deshabilitado porque no se ha firmado
    });
  });
});
