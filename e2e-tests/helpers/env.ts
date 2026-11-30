/**
 * Configuración común de los E2E: un solo sitio para las URL y las credenciales de demostración.
 *
 * - E2E_BASE_URL: dirección de la tablet, que también reenvía /api y /socket.io al backend. Por defecto
 *   http://localhost:3000, como en la CI (`vite preview` en el puerto 3000). En desarrollo con `npm run dev` de la
 *   tablet: E2E_BASE_URL=http://localhost:5173.
 * - E2E_API_BASE y E2E_FRONTEND_URL: solo si la API y la tablet están en direcciones distintas.
 * - Credenciales: las del seed de demostración (SEED_DEMO=true, `cd backend && npm run seed:demo`); en una
 *   instalación normal son aleatorias y estos valores no funcionan.
 */
const BASE_URL = (process.env.E2E_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');

export const API_BASE = process.env.E2E_API_BASE || BASE_URL;
export const FRONTEND_URL = process.env.E2E_FRONTEND_URL || BASE_URL;

export const TENANT_SLUG = process.env.E2E_TENANT_SLUG || 'departamento-it';
export const TENANT_PASSWORD = process.env.E2E_TENANT_PASSWORD || 'admin1234';
// ADR-0018: no hay perfiles IT; administra el SuperAdmin de demostración (también dentro del departamento)
export const SA_USERNAME = process.env.E2E_SA_USERNAME || 'admin';
export const SA_PASSWORD = process.env.E2E_SA_PASSWORD || 'admin1234';
