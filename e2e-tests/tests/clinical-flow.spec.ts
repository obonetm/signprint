import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import { agentKeyFor } from '../helpers/session';
import { SignaturePage } from '../pages/Signature.page';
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
    async function uploadAndOpen(page: Page, request: APIRequestContext, filename: string) {
      const tRes = await request.get(`${API_BASE}/api/tenants/default`);
      const tId = (await tRes.json()).id;
      const uploadRes = await request.post(`${API_BASE}/api/documents/upload`, {
        headers: { 'x-tenant-id': tId, 'x-local-agent-token': await agentKeyFor(request, tId) },
        multipart: {
          pdf: { name: 'dummy.pdf', mimeType: 'application/pdf', buffer: fs.readFileSync(path.join(__dirname, 'dummy.pdf')) },
          filename,
          originPc: 'TEST-PC'
        }
      });
      expect(uploadRes.status()).toBe(201);
      const testDocId = (await uploadRes.json()).document.id;
      await page.goto(FRONTEND_URL);
      const card = page.locator(`article#doc-card-${testDocId}`);
      await expect(card).toBeVisible({ timeout: 10000 });
      await card.click();
    }

    // Con la sesión del profesional iniciada, el documento se abre en el editor sin firmas
    test('Test 2 (UI - Flujo de Firma): Al clicar un documento se abre el editor y no se puede confirmar sin firmas', async ({ page, request }) => {
      await uploadAndOpen(page, request, 'Doc-e2esign.pdf');
      await expect(new SignaturePage(page).signatureCanvas).toBeVisible({ timeout: 5000 });
      const confirmBtn = page.locator('#btn-confirm-sign');
      await expect(confirmBtn).toBeVisible();
      await expect(confirmBtn).toBeDisabled();
    });

    // B3: con la tablet en manos del paciente no hay forma de salir del documento sin el PIN del profesional
    test('Test 3 (UI - Seguridad del Kiosco): En modo firmante la tablet queda bloqueada en el documento', async ({ page, request }) => {
      await uploadAndOpen(page, request, 'Doc-e2esign-bloqueo.pdf');
      const signature = new SignaturePage(page);
      await signature.handOverTo('PATIENT', 'Paciente de Prueba');
      await expect(page.locator('#editor-close')).toHaveCount(0);
      await expect(page.locator('#btn-confirm-sign')).toHaveCount(0);
      await signature.drawSignature();
      await page.locator('#btn-finish-turn').click();
      await expect(page.locator('#btn-unlock-handoff')).toBeVisible();
    });
  });
});
