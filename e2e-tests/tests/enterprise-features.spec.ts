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

});
