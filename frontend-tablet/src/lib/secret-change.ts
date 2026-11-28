/**
 * Cambio obligatorio del PIN / contraseña inicial (H-1). El servidor lo indica en el login
 * (`mustChangeSecret: true`) o respondiendo 403 con este código a cualquier otra petición.
 */
export const MUST_CHANGE_SECRET_CODE = 'MUST_CHANGE_SECRET';
const STORAGE_KEY = 'must_change_secret';
export const MUST_CHANGE_SECRET_EVENT = 'clinicsign:must-change-secret';

export const isSecretChangePending = (): boolean => localStorage.getItem(STORAGE_KEY) === '1';

export function markSecretChangePending(): void {
  localStorage.setItem(STORAGE_KEY, '1');
  window.dispatchEvent(new Event(MUST_CHANGE_SECRET_EVENT));
}

export function clearSecretChangePending(): void {
  localStorage.removeItem(STORAGE_KEY);
  window.dispatchEvent(new Event(MUST_CHANGE_SECRET_EVENT));
}
