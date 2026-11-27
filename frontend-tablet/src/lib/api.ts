import axios from 'axios';
import { markSecretChangePending, MUST_CHANGE_SECRET_CODE } from './secret-change';
import { notify } from './notify';
import { ROLES } from '../types';

export const API_BASE = '';

/**
 * Instancia de Axios preconfigurada.
 * Añade automáticamente la cabecera X-Operator-Id desde localStorage
 * en todas las peticiones que lo requieran.
 */
const api = axios.create({
  baseURL: API_BASE,
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('auth_token');
  const operatorId = localStorage.getItem('current_operator_id');
  const tenantId = localStorage.getItem('current_tenant_id');
  const deviceToken = localStorage.getItem('device_token');

  if (token) {
    config.headers['Authorization'] = `Bearer ${token}`;
  }
  
  // Legacy: Keep sending X-Operator-Id for routes not yet using JWT
  if (operatorId) {
    config.headers['X-Operator-Id'] = operatorId;
  }
  
  if (deviceToken) {
    config.headers['X-Device-Token'] = deviceToken;
  }

  if (tenantId) {
    config.headers['X-Tenant-Id'] = tenantId;
    
    // Si somos SuperAdmin e intentamos acceder a un tenant, estamos haciendo Impersonation
    const role = localStorage.getItem('current_operator_role');
    if (role === ROLES.SUPERADMIN) {
      config.headers['X-Impersonate-Tenant-Id'] = tenantId;
    }
  }
  
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    const url: string = error.config?.url ?? '';
    const isAuthEndpoint = url.includes('/login') || url.includes('/logout');

    // Solo 401 (token inválido, caducado o sesión cerrada) termina la sesión. Un 403 es falta de
    // permisos para ESA acción: el profesional sigue con sesión válida.
    // H-1: credencial inicial pendiente de cambio → la App muestra la pantalla de cambio obligatorio
    if (error.response?.status === 403 && error.response?.data?.code === MUST_CHANGE_SECRET_CODE) {
      markSecretChangePending();
    }
    // E2: la instalación exige verificación en dos pasos a IT y esta cuenta aún no la tiene
    if (error.response?.status === 403 && error.response?.data?.code === 'TOTP_ENROLLMENT_REQUIRED') {
      notify.info('Active la verificación en dos pasos en Configuración → Seguridad y Firma para seguir administrando.');
    }
    // B2: licencia no válida → el servidor está en solo lectura; se avisa sin cerrar la sesión
    if (error.response?.status === 503 && error.response?.data?.code === 'LICENSE_READ_ONLY') {
      notify.error(error.response.data.error);
    }

    if (error.response?.status === 401) {
      if (!isAuthEndpoint) {
        localStorage.removeItem('auth_token');
        localStorage.removeItem('current_operator_id');
        localStorage.removeItem('current_tenant_id');
        localStorage.removeItem('device_token');
        window.location.href = '/login';
      }
    }
    return Promise.reject(error);
  }
);

export default api;
