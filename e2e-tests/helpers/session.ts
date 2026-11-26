import type { APIRequestContext } from '@playwright/test';

/**
 * Los E2E usan las credenciales de DEMOSTRACIÓN, que solo existen si el seed se ejecutó con
 * SEED_DEMO=true  (cd backend && npm run seed:demo). En una instalación normal las credenciales
 * son aleatorias y estos valores no funcionan. Se pueden sobrescribir con variables de entorno.
 */
const API_BASE = process.env.E2E_API_BASE || 'http://localhost:3000';
const TENANT_SLUG = process.env.E2E_TENANT_SLUG || 'departamento-it';
const TENANT_PASSWORD = process.env.E2E_TENANT_PASSWORD || 'admin1234';
const IT_OPERATOR = process.env.E2E_IT_OPERATOR || 'IT-ADMIN';
const IT_PIN = process.env.E2E_IT_PIN || '1234';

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

  const userRes = await request.post(`${API_BASE}/api/users/login`, {
    data: { operatorId: IT_OPERATOR, pin: IT_PIN },
    headers: { 'X-Tenant-Id': tenant.id, 'X-Device-Token': tenant.deviceToken },
  });
  if (!userRes.ok()) throw new Error(`Login de IT falló (${userRes.status()}).`);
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
