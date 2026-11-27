import { afterEach, describe, expect, it, vi } from 'vitest';
import { endDeviceSession, endOperatorSession, sessionStore } from '../lib/session';
import { onAdminRefresh, requestAdminRefresh } from '../lib/admin-refresh';

/** AUDITORIA SPA-5 (restos): acceso tipado a la sesión y canal de recarga de los paneles de administración. */
describe('sessionStore', () => {
  afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

  it('lee, escribe y borra las claves de sesión', () => {
    sessionStore.set('auth_token', 't');
    expect(sessionStore.get('auth_token')).toBe('t');
    sessionStore.remove('auth_token');
    expect(sessionStore.get('auth_token')).toBeNull();
  });

  it('sin almacenamiento disponible no rompe la pantalla', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('SecurityError'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
    expect(sessionStore.get('auth_token')).toBeNull();
    expect(() => sessionStore.set('auth_token', 't')).not.toThrow();
  });

  it('cerrar la sesión conserva el emparejamiento; desemparejar conserva la identidad de la tablet', () => {
    for (const k of ['auth_token', 'current_operator_id', 'current_tenant_id', 'device_token', 'device_tablet_id'] as const) sessionStore.set(k, 'x');
    endOperatorSession();
    expect(sessionStore.get('auth_token')).toBeNull();
    expect(sessionStore.get('current_tenant_id')).toBe('x');
    endDeviceSession();
    expect(sessionStore.get('device_token')).toBeNull();
    expect(sessionStore.get('device_tablet_id')).toBe('x');
  });
});

describe('admin-refresh', () => {
  it('avisa a los suscritos hasta que se dan de baja', () => {
    const a = vi.fn();
    const off = onAdminRefresh(a);
    requestAdminRefresh();
    off();
    requestAdminRefresh();
    expect(a).toHaveBeenCalledTimes(1);
  });
});
