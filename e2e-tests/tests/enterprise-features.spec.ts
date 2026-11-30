import { test, expect } from '@playwright/test';
import { API_BASE } from '../helpers/env';

test.describe('Enterprise & IT Features End-to-End', () => {

  test('Test 1: Healthcheck público (/api/health) devuelve solo { status } con 200 o 207 (B1)', { tag: '@smoke' }, async ({ request }) => {
    const response = await request.get(`${API_BASE}/api/health`);
    
    // Puede ser 200 (OK) o 207 (Degradado si falta la licencia o motor Python)
    expect([200, 207]).toContain(response.status());
    
    // El detalle (BD, motor, licencia, versiones) solo lo ve IT en /api/health/details
    const health = await response.json();
    expect(Object.keys(health)).toEqual(['status']);
    expect(['ok', 'degraded']).toContain(health.status);
  });

  test('Test 2: Instalador Dinámico del Agente (/api/agent/install.bat) se genera correctamente', async ({ request }) => {
    const tRes = await request.get(`${API_BASE}/api/tenants/default`);
    const tId = (await tRes.json()).id;
    // Simulamos una petición desde una IP local como haría un hospital
    const response = await request.get(`${API_BASE}/api/agent/install.bat`, {
      headers: {
        'Host': '192.168.1.50:3000',
        'x-tenant-id': tId
      }
    });
    
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('application/bat');
    expect(response.headers()['content-disposition']).toContain('attachment; filename="install-clinical-agent.bat"');
    
    const batContent = await response.text();
    
    // La URL del servidor: PUBLIC_BASE_URL si está configurada (lo normal; en la CI, E2E_PUBLIC_BASE_URL); si no, la
    // del Host de la petición, que este test fija a 192.168.1.50:3000
    const base = process.env.E2E_PUBLIC_BASE_URL || 'http://192.168.1.50:3000';
    expect(batContent).toContain(`API_BASE_URL=${base}`);
    expect(batContent).toContain(`API_UPLOAD_URL=${base}/api/documents/upload`);
    expect(batContent).toContain('windows-agent.exe');
  });

});
