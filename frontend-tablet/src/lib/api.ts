import axios from 'axios';
import { markSecretChangePending, MUST_CHANGE_SECRET_CODE } from './secret-change';
import { notify } from './notify';
import { endSessionAfter401, sessionStore } from './session';
import { ROLES } from '../types';
import { DEVICE_BLOCKED_CODE, handleDeviceBlocked } from './device-blocked';
import { recordServerDate } from './server-clock';

export const API_BASE = '';

/** E2: dónde activa cada cuenta la verificación en dos pasos (IT en Configuración; SuperAdmin en su panel). */
export function totpEnrollmentNotice(role: string | null): string {
  return role === ROLES.SUPERADMIN
    ? 'Active la verificación en dos pasos en la pestaña «Seguridad» del panel de SuperAdmin para seguir administrando.'
    : 'Active la verificación en dos pasos en Configuración → Seguridad y Firma para seguir administrando.';
}

/**
 * Instancia de Axios preconfigurada: añade la sesión (Authorization), el token de la tablet y el departamento
 * guardados en localStorage. El operador sale siempre del token en el servidor, nunca de una cabecera.
 */
const api = axios.create({
  baseURL: API_BASE,
});

api.interceptors.request.use((config) => {
  const token = sessionStore.get('auth_token');
  const tenantId = sessionStore.get('current_tenant_id');
  const deviceToken = sessionStore.get('device_token');

  if (token) {
    config.headers['Authorization'] = `Bearer ${token}`;
  }

  if (deviceToken) {
    config.headers['X-Device-Token'] = deviceToken;
  }

  if (tenantId) {
    config.headers['X-Tenant-Id'] = tenantId;
    
    // Si somos SuperAdmin e intentamos acceder a un tenant, estamos haciendo Impersonation
    const role = sessionStore.get('current_operator_role');
    if (role === ROLES.SUPERADMIN) {
      config.headers['X-Impersonate-Tenant-Id'] = tenantId;
    }
  }
  
  return config;
});

api.interceptors.response.use(
  (response) => {
    recordServerDate(response.headers?.['date']); // T-07.4
    return response;
  },
  (error) => {
    if (error.response) recordServerDate(error.response.headers?.['date']); // T-07.4: un 4xx también es contacto
    const url: string = error.config?.url ?? '';
    const isAuthEndpoint = url.includes('/login') || url.includes('/logout');

    // Solo 401 (token inválido, caducado o sesión cerrada) termina la sesión. Un 403 es falta de
    // permisos para ESA acción: el profesional sigue con sesión válida.
    // H-1: credencial inicial pendiente de cambio → la App muestra la pantalla de cambio obligatorio
    if (error.response?.status === 403 && error.response?.data?.code === MUST_CHANGE_SECRET_CODE) {
      markSecretChangePending();
    }
    // E2: la instalación exige verificación en dos pasos a IT y SuperAdmin, y esta cuenta aún no la tiene
    if (error.response?.status === 403 && error.response?.data?.code === 'TOTP_ENROLLMENT_REQUIRED') {
      notify.info(totpEnrollmentNotice(sessionStore.get('current_operator_role')));
    }
    // T-07.5: tablet bloqueada o dada de baja en el inventario → se borra lo local y se vuelve a la entrada
    if (error.response?.status === 403 && error.response?.data?.code === DEVICE_BLOCKED_CODE) {
      void handleDeviceBlocked();
    }
    // B2: licencia no válida → el servidor está en solo lectura; se avisa sin cerrar la sesión
    if (error.response?.status === 503 && error.response?.data?.code === 'LICENSE_READ_ONLY') {
      notify.error(error.response.data.error);
    }

    if (error.response?.status === 401 && !isAuthEndpoint) {
      // ROB-8: si caducó la sesión del profesional, la tablet sigue emparejada (antes se borraba todo y se
      // redirigía a /login, que no es una ruta de la aplicación). La App vuelve a la pantalla de login que toque.
      const hadOperatorToken = typeof error.config?.headers?.Authorization === 'string';
      endSessionAfter401(hadOperatorToken);
      window.location.assign('/');
    }
    return Promise.reject(error);
  }
);

/**
 * Cliente para las llamadas previas a la sesión (lista pública de departamentos, login de departamento y de
 * superadmin, y su cambio de contraseña obligatorio). No lleva los interceptores de `api`: no debe enviar la
 * sesión, el departamento ni el token de la tablet que hubiera de antes, y un 401 aquí es una credencial
 * incorrecta, no una sesión caducada que haya que cerrar (AUDITORIA DUP-10).
 */
export const publicApi = axios.create({ baseURL: API_BASE });

export default api;
