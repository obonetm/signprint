/**
 * Aviso entre los paneles de IT y de SuperAdmin (usuarios y departamentos) de que los datos han cambiado y hay que
 * recargarlos (AUDITORIA SPA-5). Antes era un evento `admin-refresh` en `window` con el nombre escrito a mano en
 * cada sitio; ahora es un canal local de este módulo.
 */
const listeners = new Set<() => void>();

/** Pide a los paneles abiertos que recarguen sus datos. */
export function requestPanelRefresh(): void {
  for (const listener of [...listeners]) listener();
}

/** Se suscribe a las peticiones de recarga; devuelve la función para darse de baja. */
export function onPanelRefresh(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
