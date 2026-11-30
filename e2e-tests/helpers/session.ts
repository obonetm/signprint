import { generateKeyPairSync } from 'crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { API_BASE, SA_PASSWORD, SA_USERNAME, TENANT_PASSWORD, TENANT_SLUG } from './env';

/**
 * Los E2E usan las credenciales de DEMOSTRACIÓN, que solo existen si el seed se ejecutó con
 * SEED_DEMO=true  (cd backend && npm run seed:demo). En una instalación normal las credenciales
 * son aleatorias y estos valores no funcionan. Se pueden sobrescribir con variables de entorno (helpers/env.ts).
 */

export interface E2ESession {
  tenantId: string;
  tenantName: string;
  deviceToken: string;
  itToken: string;
  itUser: { operatorId: string; role: string; name: string };
}

export async function loginAsIT(request: APIRequestContext): Promise<E2ESession> {
  const tenantRes = await request.post(`${API_BASE}/api/tenants/login`, { data: { slug: TENANT_SLUG, password: TENANT_PASSWORD } });
  if (!tenantRes.ok()) throw new Error(`Login de departamento falló (${tenantRes.status()}). ¿Se ejecutó el seed con SEED_DEMO=true?`);
  const tenant = await tenantRes.json();

  // ADR-0018: la administración del departamento la hace el SuperAdmin (su token y el X-Tenant-Id del departamento)
  const userRes = await request.post(`${API_BASE}/api/superadmin/login`, { data: { username: SA_USERNAME, password: SA_PASSWORD } });
  if (!userRes.ok()) throw new Error(`Login de SuperAdmin falló (${userRes.status()}).`);
  const user = await userRes.json();

  return {
    tenantId: tenant.id, tenantName: tenant.name, deviceToken: tenant.deviceToken,
    itToken: user.token, itUser: user.user,
  };
}

let cachedAgentKey: { tenantId: string; key: string } | null = null;

/** Clave del agente del departamento (se genera una vez por ejecución y se reutiliza). */
export async function agentKeyFor(request: APIRequestContext, tenantId: string): Promise<string> {
  if (cachedAgentKey?.tenantId === tenantId) return cachedAgentKey.key;
  const session = await loginAsIT(request);
  const res = await request.post(`${API_BASE}/api/settings/agent-key`, {
    headers: { 'X-Tenant-Id': tenantId, Authorization: `Bearer ${session.itToken}` },
  });
  if (!res.ok()) throw new Error(`No se pudo generar la clave del agente (${res.status()}).`);
  cachedAgentKey = { tenantId, key: (await res.json()).agentKey };
  return cachedAgentKey.key;
}

let cachedTemplate: string | null = null;
/** Palabra clave de la plantilla de las pruebas: un PDF cuyo nombre la contiene se asocia a ella. */
export const E2E_TEMPLATE_KEYWORD = 'e2esign';

/**
 * Plantilla de las pruebas de firma (un recuadro de firma del paciente y otro del profesional). Se crea si
 * no existe: así los E2E no dependen de las plantillas que haya en la BD de demo.
 */
export async function ensureE2ETemplate(request: APIRequestContext): Promise<string> {
  if (cachedTemplate) return cachedTemplate;
  const session = await loginAsIT(request);
  const headers = { 'X-Tenant-Id': session.tenantId, Authorization: `Bearer ${session.itToken}` };
  // Recuadros arriba de la página: con 1280×720 la parte baja queda bajo la barra inferior del editor
  const name = `Plantilla E2E (${E2E_TEMPLATE_KEYWORD} v3)`;
  const list = await request.get(`${API_BASE}/api/templates`, { headers });
  const existing = list.ok() ? ((await list.json()) as Array<{ id: string; name: string }>).find(t => t.name === name) : undefined;
  if (existing) return (cachedTemplate = existing.id);
  const schema = [
    { id: 'e2e-firma-paciente', type: 'firma', x: 60, y: 160, width: 260, height: 110, page: 1, label: 'Paciente', signerRole: 'PATIENT' },
    { id: 'e2e-firma-profesional', type: 'firma', x: 420, y: 160, width: 260, height: 110, page: 1, label: 'Profesional', signerRole: 'PROFESSIONAL' },
  ];
  const created = await request.post(`${API_BASE}/api/templates`, {
    headers,
    multipart: { name, schemaJson: JSON.stringify(schema), keywords: E2E_TEMPLATE_KEYWORD },
  });
  if (created.status() !== 201) throw new Error(`No se pudo crear la plantilla E2E (${created.status()}): ${await created.text()}`);
  return (cachedTemplate = (await created.json()).id);
}

export const E2E_DOCTOR = { operatorId: 'DOC-E2E-FIRMA', name: 'Dra. E2E Firma', initialPin: '2468', pin: '1357' };

/**
 * Sesión de un profesional (todos firman, ADR-0018; el SuperAdmin no). Lo crea si no existe
 * y deja en el navegador la misma sesión que dejaría el login de la tablet.
 */
export async function loginDoctorInBrowser(page: Page, request: APIRequestContext): Promise<void> {
  const it = await loginAsIT(request);
  const headers = { 'X-Tenant-Id': it.tenantId, Authorization: `Bearer ${it.itToken}` };
  const deviceHeaders = { 'X-Tenant-Id': it.tenantId, 'X-Device-Token': it.deviceToken };
  const login = (pin: string) => request.post(`${API_BASE}/api/users/login`, { data: { operatorId: E2E_DOCTOR.operatorId, pin }, headers: deviceHeaders });

  let res = await login(E2E_DOCTOR.pin);
  let user: { token: string; user: { operatorId: string; role: string; name: string }; mustChangeSecret?: boolean };
  if (res.ok() && !(await res.json()).mustChangeSecret) {
    user = await res.json();
  } else {
    // Primera vez: el SuperAdmin lo da de alta con un PIN inicial y el profesional debe cambiarlo (H-1)
    const created = await request.post(`${API_BASE}/api/users`, { headers, data: { operatorId: E2E_DOCTOR.operatorId, name: E2E_DOCTOR.name, category: 'doctor', pin: E2E_DOCTOR.initialPin } });
    if (created.status() !== 201 && created.status() !== 409) throw new Error(`No se pudo crear el profesional E2E (${created.status()}): ${await created.text()}`);
    res = await login(E2E_DOCTOR.initialPin);
    if (!res.ok()) throw new Error(`Login del profesional E2E falló (${res.status()}): ${await res.text()}`);
    const first = await res.json();
    const changed = await request.post(`${API_BASE}/api/users/me/pin`, {
      headers: { 'X-Tenant-Id': it.tenantId, Authorization: `Bearer ${first.token}` },
      data: { currentPin: E2E_DOCTOR.initialPin, newPin: E2E_DOCTOR.pin },
    });
    if (!changed.ok()) throw new Error(`Cambio de PIN del profesional E2E falló (${changed.status()}): ${await changed.text()}`);
    user = await changed.json();
  }

  await page.goto(API_BASE);
  await page.evaluate(({ it, user }) => {
    localStorage.setItem('device_token', it.deviceToken);
    localStorage.setItem('current_tenant_id', it.tenantId);
    localStorage.setItem('current_tenant_name', it.tenantName);
    localStorage.setItem('current_operator_id', user.user.operatorId);
    localStorage.setItem('current_operator_role', user.user.role);
    localStorage.setItem('current_operator_name', user.user.name);
    localStorage.setItem('auth_token', user.token);
  }, { it, user });
  await page.goto(API_BASE);
}

/**
 * Abre un documento para firmarlo como el médico de las pruebas: inicia su sesión, pulsa la tarjeta y confirma con su
 * PIN. IT no reclama documentos (D3, ADR-0009): con su sesión la tarjeta abre la vista previa de solo lectura.
 */
export async function openAsDoctor(page: Page, request: APIRequestContext, documentId: string): Promise<void> {
  await loginDoctorInBrowser(page, request);
  const card = page.locator(`article#doc-card-${documentId}`);
  await card.waitFor({ state: 'visible', timeout: 10000 });
  await card.click();
  const identification = page.getByRole('heading', { name: 'Identificación' });
  if (await identification.isVisible({ timeout: 3000 }).catch(() => false)) {
    for (const digit of E2E_DOCTOR.pin) await page.getByRole('button', { name: digit, exact: true }).click();
    const accept = page.getByRole('button', { name: 'Aceptar' });
    if (await accept.isEnabled().catch(() => false)) await accept.click();
  }
}

/**
 * Clave PÚBLICA de custodia biométrica del departamento de demostración (PD-01). Desde T-01.1 el servidor no genera
 * ninguna: sin una clave importada la tablet no puede cifrar el vector biométrico y la firma falla («No hay clave de
 * cifrado biométrico»). Como haría IT, se importa una RSA de 4096 bits (ADR-0001) si no hay ninguna activa. La
 * privada se descarta al momento: el E2E nunca descifra el vector, y así ninguna clave privada llega al repositorio.
 */
export async function ensureE2ECustodyKey(request: APIRequestContext): Promise<void> {
  const session = await loginAsIT(request);
  const headers = { 'X-Tenant-Id': session.tenantId, Authorization: `Bearer ${session.itToken}` };
  const status = await request.get(`${API_BASE}/api/settings/biometric-key`, { headers });
  if (!status.ok()) throw new Error(`No se pudo consultar la clave de custodia (${status.status()}): ${await status.text()}`);
  if ((await status.json()).custody === 'escrow') return;

  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 4096 });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const imported = await request.post(`${API_BASE}/api/settings/biometric-key`, {
    headers, data: { publicKeyPem, label: 'Clave de custodia E2E (solo pruebas, sin clave privada)' },
  });
  if (imported.status() !== 201) throw new Error(`No se pudo importar la clave de custodia (${imported.status()}): ${await imported.text()}`);
}
