import { test as setup, expect } from '@playwright/test';
import path from 'path';
import { ensureE2ECustodyKey, ensureE2ETemplate } from '../helpers/session';
import { API_BASE, FRONTEND_URL, SA_PASSWORD, SA_USERNAME, TENANT_PASSWORD, TENANT_SLUG } from '../helpers/env';

const authFile = path.join(__dirname, '../playwright/.auth/it.json');

// T-09.3: @smoke porque las pruebas de humo dependen de esta sesión (proyecto `setup`)
setup('Autenticación del SuperAdmin administrando el departamento (ADR-0018)', { tag: '@smoke' }, async ({ page, request }) => {
  // 1. En lugar de usar la UI, podemos hacer login vía API para ser más rápidos
  // 1. Department Login (Tenant)
  const tenantRes = await request.post(`${API_BASE}/api/tenants/login`, {
    data: { slug: TENANT_SLUG, password: TENANT_PASSWORD }
  });
  
  if (!tenantRes.ok()) {
    console.error('Error in tenant login:', await tenantRes.text());
  }
  expect(tenantRes.ok()).toBeTruthy();
  const tenantData = await tenantRes.json();

  // 2. SuperAdmin de demostración: administra el departamento con su token (ADR-0018: no hay perfil IT)
  const userRes = await request.post(`${API_BASE}/api/superadmin/login`, { data: { username: SA_USERNAME, password: SA_PASSWORD } });

  if (!userRes.ok()) {
    console.error('Error in user login:', await userRes.text());
  }
  expect(userRes.ok()).toBeTruthy();
  const userData = await userRes.json();
  const token = userData.token;
  
  // 3. Navigate to frontend and set all storage variables
  await page.goto(FRONTEND_URL);
  await page.evaluate(({ tenantData, userData, token }) => {
    localStorage.setItem('device_token', tenantData.deviceToken);
    localStorage.setItem('current_tenant_id', tenantData.id);
    localStorage.setItem('current_tenant_name', tenantData.name);
    localStorage.setItem('current_operator_id', 'superadmin');
    localStorage.setItem('current_operator_role', userData.user.role);
    localStorage.setItem('current_operator_name', userData.user.name);
    localStorage.setItem('auth_token', token);
  }, { tenantData, userData, token });

  // Plantilla de las pruebas de firma (se crea una vez) y clave pública de custodia biométrica (PD-01)
  await ensureE2ETemplate(request);
  await ensureE2ECustodyKey(request);

  // 3. Guardamos el estado de la sesión (Cookies y LocalStorage) en un archivo JSON
  await page.context().storageState({ path: authFile });
});
