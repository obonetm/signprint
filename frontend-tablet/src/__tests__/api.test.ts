import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { beforeEach, describe, expect, it } from 'vitest';
import api from '../lib/api';

const SESSION_KEYS = ['auth_token', 'current_operator_id', 'current_tenant_id', 'device_token'];

/** Adaptador falso: responde a cualquier petición con el estado indicado, sin red. */
const respondWith = (status: number): AxiosAdapter => async (config: InternalAxiosRequestConfig) => {
  const response = { status, statusText: '', data: {}, headers: {}, config };
  if (status < 400) return response;
  throw new AxiosError(`HTTP ${status}`, 'ERR_BAD_RESPONSE', config, null, response);
};

function startSession() {
  localStorage.setItem('auth_token', 'jwt');
  localStorage.setItem('current_operator_id', 'op-1');
  localStorage.setItem('current_tenant_id', 't-1');
  localStorage.setItem('device_token', 'dev');
}

const sessionKeysLeft = () => SESSION_KEYS.filter(k => localStorage.getItem(k) !== null);

describe('interceptores de api.ts', () => {
  beforeEach(() => {
    localStorage.clear();
    startSession();
  });

  it('añade el token, el departamento y el dispositivo a cada petición', async () => {
    let sent: InternalAxiosRequestConfig | undefined;
    await api.get('/api/documents', { adapter: async config => { sent = config; return respondWith(200)(config); } });
    expect(sent!.headers['Authorization']).toBe('Bearer jwt');
    expect(sent!.headers['X-Tenant-Id']).toBe('t-1');
    expect(sent!.headers['X-Device-Token']).toBe('dev');
    expect(sent!.headers['X-Impersonate-Tenant-Id']).toBeUndefined();
  });

  // jsdom no navega: la vuelta a / solo deja el aviso «Not implemented: navigation» en la salida
  it('401 con sesión de profesional la cierra, pero la tablet sigue emparejada con el departamento (ROB-8)', async () => {
    await expect(api.get('/api/documents', { adapter: respondWith(401) })).rejects.toBeInstanceOf(AxiosError);
    expect(sessionKeysLeft()).toEqual(['current_tenant_id', 'device_token']);
  });

  it('401 sin sesión de profesional (pantalla de login) desempareja la tablet', async () => {
    localStorage.removeItem('auth_token');
    await expect(api.get('/api/users', { adapter: respondWith(401) })).rejects.toBeInstanceOf(AxiosError);
    expect(sessionKeysLeft()).toEqual([]);
  });

  it('403 no cierra la sesión (es falta de permisos para esa acción)', async () => {
    await expect(api.get('/api/settings', { adapter: respondWith(403) })).rejects.toMatchObject({ response: { status: 403 } });
    expect(sessionKeysLeft()).toEqual(SESSION_KEYS);
  });

  it('401 en el propio login no borra nada (PIN incorrecto)', async () => {
    await expect(api.post('/api/users/login', {}, { adapter: respondWith(401) })).rejects.toBeInstanceOf(AxiosError);
    expect(sessionKeysLeft()).toEqual(SESSION_KEYS);
  });
});
