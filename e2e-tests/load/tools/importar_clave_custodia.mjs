// Importa una clave PÚBLICA de custodia biométrica en el departamento de demostración (PD-01), como lo haría IT
// desde el panel. Sin ella la tablet no puede cifrar el vector biométrico y el escenario de firma falla al sellar.
// La privada se descarta al momento: las pruebas de carga nunca descifran. Si ya hay una clave activa, no hace nada.
//
//   BASE_URL=http://127.0.0.1:3000 node importar_clave_custodia.mjs
//
// Credenciales: las del seed de demostración, o las variables E2E_* que usan también los escenarios (lib/common.js).
import { generateKeyPairSync } from 'node:crypto';

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:3000';
const TENANT_SLUG = process.env.E2E_TENANT_SLUG || 'departamento-it';
const TENANT_PASSWORD = process.env.E2E_TENANT_PASSWORD || 'admin1234';
// ADR-0018: administra el SuperAdmin de demostración (no hay perfil IT)
const SA_USERNAME = process.env.E2E_SA_USERNAME || 'admin';
const SA_PASSWORD = process.env.E2E_SA_PASSWORD || 'admin1234';

async function call(method, path, { headers = {}, body } = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${text}`);
  return text ? JSON.parse(text) : {};
}

const tenant = await call('POST', '/api/tenants/login', { body: { slug: TENANT_SLUG, password: TENANT_PASSWORD } });
const it = await call('POST', '/api/superadmin/login', { body: { username: SA_USERNAME, password: SA_PASSWORD } });
const auth = { 'X-Tenant-Id': tenant.id, Authorization: `Bearer ${it.token}` };

const status = await call('GET', '/api/settings/biometric-key', { headers: auth });
if (status.custody === 'escrow') {
  console.log('[load] El departamento ya tiene una clave de custodia activa.');
} else {
  // ADR-0001: RSA de 4096 bits como mínimo
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 4096 });
  await call('POST', '/api/settings/biometric-key', {
    headers: auth,
    body: {
      publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      label: 'Clave de custodia de las pruebas de carga (sin clave privada)',
    },
  });
  console.log('[load] Clave pública de custodia importada.');
}
