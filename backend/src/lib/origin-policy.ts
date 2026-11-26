import net from 'net';

/**
 * Orígenes de navegador admitidos por CORS y Socket.io (auditoría B3).
 *
 * En modo standalone (servidor en la red local, sin proxy ni HTTPS) ya no se acepta cualquier origen:
 * solo los de ALLOWED_ORIGINS / desarrollo y los de la red local privada (localhost, 127.0.0.0/8,
 * 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, IPv6 ::1, fc00::/7 y fe80::/10). Un nombre de dominio
 * público (p. ej. una web cualquiera abierta en el navegador de la tablet) no entra.
 */

function isPrivateIPv4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function isPrivateIPv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === '::1') return true;
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIPv4(mapped[1]);
  return /^f[cd][0-9a-f]{2}:/.test(lower) || /^fe[89ab][0-9a-f]:/.test(lower);
}

export function isPrivateNetworkHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (net.isIPv4(host)) return isPrivateIPv4(host);
  if (net.isIPv6(host)) return isPrivateIPv6(host);
  return false;
}

/** Origen http(s) cuyo host es una dirección de la red local privada. */
export function isPrivateNetworkOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (url.protocol === 'http:' || url.protocol === 'https:') && isPrivateNetworkHostname(url.hostname);
  } catch {
    return false;
  }
}

const defaultPort = (protocol: string) => (protocol === 'https:' ? '443' : '80');

/**
 * La SPA servida por el propio servidor: el Origin coincide con el Host de la petición. Se compara
 * también el puerto cuando la cabecera Host lo trae (standalone, acceso directo). Detrás del proxy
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
