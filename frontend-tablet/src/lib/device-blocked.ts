import { wipeOfflineQueue } from './db';
import { endDeviceSession } from './session';
import { notify } from './notify';

/** Código del servidor para una tablet bloqueada o dada de baja en el inventario (C1). */
export const DEVICE_BLOCKED_CODE = 'DEVICE_BLOCKED';

let handling = false;

/**
 * T-07.5: la tablet está bloqueada o dada de baja. Se borra todo lo local (cola de firmas, conflictos y caché), se
 * desempareja del departamento y se vuelve a la pantalla de entrada. Lo provoca un 403 `DEVICE_BLOCKED` de la API o
 * el aviso del service worker al sincronizar.
 */
export async function handleDeviceBlocked(): Promise<void> {
  if (handling) return;
  handling = true;
  try { await wipeOfflineQueue(); } catch (err) { console.error('[Dispositivo] No se pudo vaciar la cola local:', err); }
  try {
    if ('caches' in window) await Promise.all((await caches.keys()).map(name => caches.delete(name)));
  } catch (err) {
    console.error('[Dispositivo] No se pudo borrar la caché:', err);
  }
  endDeviceSession();
  notify.error('Esta tablet está bloqueada en el inventario del departamento: se han borrado sus datos locales. Avise a IT.');
  window.location.assign('/');
}
