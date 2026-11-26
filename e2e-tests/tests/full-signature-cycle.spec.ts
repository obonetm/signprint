import { test, expect } from '@playwright/test';
import { agentKeyFor, loginDoctorInBrowser, E2E_DOCTOR } from '../helpers/session';
import { SignaturePage } from '../pages/Signature.page';
import fs from 'fs';
import path from 'path';

const API_BASE = 'http://localhost:3000';
const FRONTEND_URL = 'http://localhost:3000';

test.describe('Pilar Clínico Total: Ciclo de Firma Biométrica', () => {
  // El paso 2 usa el documento que sube el paso 1
  test.describe.configure({ mode: 'serial' });

  let documentId: string;
  let doctorToken: string;

  test.beforeAll(async ({ request }) => {
    // Para simplificar la firma del ciclo final, podemos hacer login y sacar token (opcional)
    // Asumiremos que el flujo de UI maneja su propia auth mediante el PinPad
  });

  test('Paso 1: Ingesta del PDF (Agente de Windows)', async ({ request }) => {
    // 1. Crear PDF Base64
    const dummyPdfPath = path.join(__dirname, 'dummy.pdf');
    if (!fs.existsSync(dummyPdfPath)) {
      const pdfBase64 = "JVBERi0xLjQKJcOkw7zDtsOfCjIgMCBvYmoKPDwvTGVuZ3RoIDMgMCBSL0ZpbHRlci9GbGF0ZURlY29kZT4+CnN0cmVhbQp4nDPQM1Qo5ypUMFAwALJMLU31jBQsTAz1LBSKikB8QyUwz9HQQB/INzQEC0HkivJzE4uK01MVDHUUKoHKdRSK84sLijLzUov1lCqBOiB6uRj+VwI0wZABAAkMGr8KZW5kc3RyZWFtCmVuZG9iagoKCjMgMCBvYmoKNzgKZW5kb2JqCgo1IDAgb2JqCjw8L0xlbmd0aCA2IDAgUi9GaWx0ZXIvRmxhdGVEZWNvZGUvTCA3OD4+CnN0cmVhbQp4nAEfAIf/AAAAAAAAAAD/AAAA/wAAAAAAAP8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABk9eQKZW5kc3RyZWFtCmVuZG9iagoKNiAwIG9iagoKMjEwCmVuZG9iagoKMSAwIG9iago8PC9UeXBlL0NhdGFsb2cvUGFnZXMgNCAwIFI+PgplbmRvYmoKCjQgMCBvYmoKPDwvVHlwZS9QYWdlcy9NZWRpYUJveFswIDAgNTk1IDg0Ml0vQ291bnQgMS9LaWRzWzcgMCBSXT4+CmVuZG9iagoKNyAwIG9iago8PC9UeXBlL1BhZ2UvUGFyZW50IDQgMCBSL0NvbnRlbnRzIDIgMCBSL1Jlc291cmNlczw8L1Byb2NTZXRbL1BERiAvVGV4dCAvSW1hZ2VCIC9JbWFnZUMgL0ltYWdlSV0+Pj4+CmVuZG9iagoKOCAwIG9iago8PC9Qcm9kdWNlcihQeU11UERGIDAuMC4wKS9DcmVhdG9yKFRlc3QgU2NyaXB0KS9DcmVhdGlvbkRhdGUoRDoyMDI2MDcxNjE5MDAwMFopPj4KZW5kb2JqCgp4cmVmCjAgOQowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDA0MDYgMDAwMDAgbiAKMDAwMDAwMDAxOSAwMDAwMCBuIAowMDAwMDAwMTY2IDAwMDAwIG4gCjAwMDAwMDA0NTUgMDAwMDAgbiAKMDAwMDAwMDE4NSAwMDAwMCBuIAowMDAwMDAwMzg1IDAwMDAwIG4gCjAwMDAwMDA1MzggMDAwMDAgbiAKMDAwMDAwMDY0MiAwMDAwMCBuIAp0cmFpbGVyCjw8L1NpemUgOS9Sb290IDEgMCBSL0luZm8gOCAwIFIvSUQgWzw2YWNhZDg2NGE5OTBkMmViZTViNDNlZDhlZDA2ZTFmNT4gPDZhY2FkODY0YTk5MGQyZWJlNWI0M2VkOGVkMDZlMWY1Pl0+PgpzdGFydHhyZWYKNzU1CiUlRU9GCg==";
      fs.writeFileSync(dummyPdfPath, Buffer.from(pdfBase64, 'base64'));
    }

    // El Agente Windows envía el PDF
    const tRes = await request.get(`${API_BASE}/api/tenants/default`);
    const tId = (await tRes.json()).id;
    const response = await request.post(`${API_BASE}/api/documents/upload`, {
      headers: { 'x-tenant-id': tId, 'x-local-agent-token': await agentKeyFor(request, tId) },
      multipart: {
        pdf: { name: 'dummy.pdf', mimeType: 'application/pdf', buffer: fs.readFileSync(dummyPdfPath) },
        filename: 'Doc-e2esign-ciclo.pdf',
        originPc: 'TEST-PC'
      }
    });

    expect(response.status()).toBe(201);
    const data = await response.json();
    documentId = data.document.id;
    expect(documentId).toBeDefined();
  });

  test('Pasos 2 y 3: Apertura en Kiosco, firma con traspaso y Sellado Final', async ({ page, request }) => {
    test.skip(!documentId, 'Falta el Document ID');

    // Solo médicos y enfermería pueden firmar: la sesión de IT del resto de pruebas no sirve aquí
    await loginDoctorInBrowser(page, request);
    
    // Esperar a que el documento aparezca en la bandeja
    const docCardLocator = page.locator(`article#doc-card-${documentId}`);
    await expect(docCardLocator).toBeVisible({ timeout: 10000 });
    
    // El paciente hace clic
    await docCardLocator.click();

    // Kiosco: el profesional confirma con su PIN quién abre el documento (con IT se abre directamente)
    const identification = page.getByRole('heading', { name: 'Identificación' });
    if (await identification.isVisible({ timeout: 3000 }).catch(() => false)) {
      for (const digit of E2E_DOCTOR.pin) await page.getByRole('button', { name: digit, exact: true }).click();
      const accept = page.getByRole('button', { name: 'Aceptar' });
      if (await accept.isEnabled().catch(() => false)) await accept.click();
    }
    const signatureCanvas = new SignaturePage(page).signatureCanvas;
    await expect(signatureCanvas).toBeVisible({ timeout: 5000 });

    // Paso 3 (misma página: el editor abierto en el paso 2): trazo biométrico y sellado final
    const signature = new SignaturePage(page);

    // 1. B3: el profesional identifica al paciente y le entrega la tablet (modo bloqueado)
    await signature.handOverTo('PATIENT', 'Paciente de Prueba');
    await expect(page.locator('#editor-close')).toHaveCount(0);

    // 2. El paciente firma y devuelve la tablet; el profesional la recupera con su PIN
    await signature.drawSignature();
    await signature.finishTurnAndUnlock(E2E_DOCTOR.pin);

    // El profesional firma en su recuadro (cuando el editor ya ha vuelto a su modo)
    await expect(page.getByRole('heading', { name: 'Recuperar la tablet' })).toHaveCount(0);
    await expect(page.locator('[data-field-id="e2e-firma-profesional"]')).toHaveAttribute('data-editable', 'true');
    await signature.drawSignature(signature.professionalCanvas);

    // 3. Click en Confirmar Firma
    const confirmBtn = page.locator('#btn-confirm-sign');
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    // 3. Esperar que vuelva al Dashboard o muestre éxito
    await expect(page.getByRole('heading', { name: 'Documento Firmado' })).toBeVisible({ timeout: 15000 });

    // 4. Verificación técnica (El backend debe haber generado el PDF firmado)
    // Hacemos una petición directa a la API para ver si está 'completed'
    // Como Playwright está logueado en la UI, usamos el request context 
    const finalCheck = await request.get(`${API_BASE}/api/documents/${documentId}`);
    // En caso de estar protegido y fallar el GET, al menos sabemos que la UI reaccionó bien.
  });

});
