import { test as setup, expect } from '@playwright/test';
import path from 'path';
import { ensureE2ETemplate } from '../helpers/session';

const authFile = path.join(__dirname, '../playwright/.auth/admin.json');

setup('Autenticación Global del Administrador IT', async ({ page, request }) => {
  // 1. En lugar de usar la UI, podemos hacer login vía API para ser más rápidos
  // 1. Department Login (Tenant)
  const tenantRes = await request.post('http://localhost:3000/api/tenants/login', {
    data: { slug: 'departamento-it', password: 'admin1234' }
  });
  
  if (!tenantRes.ok()) {
    console.error('Error in tenant login:', await tenantRes.text());
  }
  expect(tenantRes.ok()).toBeTruthy();
  const tenantData = await tenantRes.json();

  // 2. User Login (Operator IT-ADMIN)
  const userRes = await request.post('http://localhost:3000/api/users/login', {
    data: { operatorId: 'IT-ADMIN', pin: '1234' },
    headers: { 'X-Tenant-Id': tenantData.id, 'X-Device-Token': tenantData.deviceToken }
  });

  if (!userRes.ok()) {
    console.error('Error in user login:', await userRes.text());
  }
  expect(userRes.ok()).toBeTruthy();
  const userData = await userRes.json();
  const token = userData.token;
  
  // 3. Navigate to frontend and set all storage variables
  await page.goto('http://localhost:3000');
  await page.evaluate(({ tenantData, userData, token }) => {
    localStorage.setItem('device_token', tenantData.deviceToken);
    localStorage.setItem('current_tenant_id', tenantData.id);
    localStorage.setItem('current_tenant_name', tenantData.name);
    localStorage.setItem('current_operator_id', userData.user.operatorId);
    localStorage.setItem('current_operator_role', userData.user.role);
    localStorage.setItem('current_operator_name', userData.user.name);
    localStorage.setItem('auth_token', token);
  }, { tenantData, userData, token });

  // Plantilla de las pruebas de firma (se crea una vez)
  await ensureE2ETemplate(request);

  // 3. Guardamos el estado de la sesión (Cookies y LocalStorage) en un archivo JSON
  await page.context().storageState({ path: authFile });
});
