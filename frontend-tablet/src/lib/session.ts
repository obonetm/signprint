/**
 * Claves de sesión en localStorage y cómo se terminan (AUDITORIA ROB-8).
 *
 * Hay dos sesiones distintas en la tablet:
 *  - la del PROFESIONAL (JWT, operador, rol): dura horas y se cierra al salir o si el servidor la rechaza;
 *  - el EMPAREJAMIENTO de la tablet con el departamento (departamento y token de dispositivo): dura semanas.
 * Antes, cualquier 401 borraba las dos, y la tablet había que volver a emparejarla aunque solo hubiera caducado
 * la sesión del profesional.
 */
const OPERATOR_KEYS = ['auth_token', 'current_operator_id', 'current_operator_role', 'current_operator_name'] as const;
const DEVICE_KEYS = ['current_tenant_id', 'device_token'] as const;
/**
 * Claves que no se borran con la sesión: el nombre del departamento (lo gestiona TenantContext), la identidad de la
 * tablet (se conserva al volver a emparejarla) y las preferencias.
 */
type PersistentKey = 'current_tenant_name' | 'device_tablet_id' | 'require_pin_signed_docs';

export type SessionKey = typeof OPERATOR_KEYS[number] | typeof DEVICE_KEYS[number] | PersistentKey;

/**
 * Acceso tipado a las claves de sesión (AUDITORIA SPA-5): antes cada archivo escribía el nombre de la clave a mano
 * (un error tipográfico no lo detectaba nadie) y un localStorage no disponible (modo privado) rompía la pantalla.
 */
export const sessionStore = {
  get(key: SessionKey): string | null {
    try { return localStorage.getItem(key); } catch { return null; }
  },
  set(key: SessionKey, value: string): void {
    try { localStorage.setItem(key, value); } catch { /* almacenamiento no disponible */ }
  },
  remove(key: SessionKey): void {
    try { localStorage.removeItem(key); } catch { /* almacenamiento no disponible */ }
  },
};

function removeKeys(keys: readonly string[]): void {
  for (const key of keys) {
    try { localStorage.removeItem(key); } catch { /* almacenamiento no disponible */ }
  }
}

/** Termina la sesión del profesional; la tablet sigue emparejada con su departamento. */
export function endOperatorSession(): void {
  removeKeys(OPERATOR_KEYS);
}

/** Desempareja la tablet (además de cerrar la sesión del profesional): hay que volver a entrar en el departamento. */
export function endDeviceSession(): void {
  removeKeys(OPERATOR_KEYS);
  removeKeys(DEVICE_KEYS);
}

/**
 * Qué hacer ante un 401 de la API: si la petición llevaba sesión de profesional, solo esa sesión ha dejado de
 * valer; si no la llevaba (pantalla de login), lo rechazado es el emparejamiento de la tablet.
 */
export function endSessionAfter401(requestHadOperatorToken: boolean): void {
  if (requestHadOperatorToken) endOperatorSession();
  else endDeviceSession();
}
