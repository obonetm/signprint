/**
 * Política de orígenes de navegador para CORS y Socket.io (auditoría B3). La lista de orígenes admitidos
 * está en app.ts (`isOriginAllowed`); aquí solo se decide si la SPA viene del mismo host que la petición.
 */

const defaultPort = (protocol: string) => (protocol === 'https:' ? '443' : '80');

/**
 * La SPA servida por el propio servidor: el Origin coincide con el Host de la petición. Se compara
 * también el puerto cuando la cabecera Host lo trae (acceso directo, sin proxy). Detrás del proxy
 * nginx (`proxy_set_header Host $host`) el Host llega sin puerto y solo puede compararse el nombre.
 */
export function isSameHostOrigin(origin: string, hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  try {
    const url = new URL(origin);
    const parsedHost = new URL(`http://${hostHeader}`);
    if (url.hostname !== parsedHost.hostname) return false;
    if (!parsedHost.port) return true;
    return (url.port || defaultPort(url.protocol)) === parsedHost.port;
  } catch {
    return false;
  }
}
