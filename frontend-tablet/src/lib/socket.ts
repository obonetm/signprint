import { io } from 'socket.io-client';
import { ROLES } from '../types';
import { sessionStore } from './session';

// Usamos VITE_API_URL si existe (modo dev), de lo contrario usamos la IP relativa (producción y `vite preview`, detrás de un proxy)
const SOCKET_URL = import.meta.env.VITE_API_URL || '';

/**
 * Conexión en tiempo real. El servidor autentica el handshake con el JWT de la sesión y asigna la sala
 * del departamento a partir del TOKEN. `auth` es una función: se evalúa en cada (re)conexión, así que
 * siempre se envía el token vigente. Solo debe conectarse con la sesión iniciada (ver useSocket).
 */
export const socket = io(SOCKET_URL, {
  autoConnect: false,
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 2000,
  reconnectionDelayMax: 30000,
  auth: (cb) => {
    const tenantId = sessionStore.get('current_tenant_id');
    const isSuperAdmin = sessionStore.get('current_operator_role') === ROLES.SUPERADMIN;
    cb({
      token: sessionStore.get('auth_token'),
      tenantId,
      ...(isSuperAdmin ? { impersonateTenantId: tenantId } : {}),
    });
  },
});

// Si el servidor rechaza la sesión (AUTH_*) no se reintenta en bucle: se vuelve a conectar al iniciar sesión
socket.on('connect_error', (err) => {
  if (err.message?.startsWith('AUTH_')) {
    socket.disconnect();
  }
});
