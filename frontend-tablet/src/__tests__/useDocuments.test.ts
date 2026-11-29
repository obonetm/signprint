import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentEventPayload } from '../types/index';

const apiGet = vi.fn();
vi.mock('../lib/api', () => ({ API_BASE: '', default: { get: (...args: unknown[]) => apiGet(...args) } }));
vi.mock('../lib/notify', () => ({ notify: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

// Socket falso: guarda los manejadores para poder emitir eventos desde el test
type Handler = (payload: DocumentEventPayload) => void;
const handlers = new Map<string, Set<Handler>>();
vi.mock('../lib/socket', () => ({
  socket: {
    disconnected: false,
    connect: vi.fn(),
    on: (event: string, h: Handler) => {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(h);
    },
    off: (event: string, h: Handler) => { handlers.get(event)?.delete(h); },
  },
}));
const emit = (event: string, payload: DocumentEventPayload) => act(() => { handlers.get(event)?.forEach(h => h(payload)); });

import { useDocuments } from '../features/documents/hooks/useDocuments';

const doc = (id: string, deviceGroup: string | null, createdAt = '2026-10-31T10:00:00Z') => ({
  id, deviceGroup, createdAt, status: 'PENDING', fileName: `${id}.pdf`,
});

const lastParams = () => apiGet.mock.lastCall![1].params as Record<string, unknown>;

function render() {
  return renderHook(() => useDocuments('t-1', 'op-1', false));
}

describe('useDocuments: filtrado por grupo de quiosco (L1)', () => {
  beforeEach(() => {
    localStorage.clear();
    handlers.clear();
    apiGet.mockReset();
    apiGet.mockResolvedValue({ data: [] });
    window.history.replaceState({}, '', '/');
  });
  afterEach(() => { vi.useRealTimers(); });

  it('sin grupo pide todos los documentos del departamento, ordenados del más reciente al más antiguo', async () => {
    apiGet.mockResolvedValue({ data: [doc('a', null, '2026-10-31T09:00:00Z'), doc('b', 'X', '2026-10-31T11:00:00Z')] });
    const { result } = render();

    await waitFor(() => expect(result.current.loadState).toBe('ready'));
    expect(result.current.kioskGroup).toBeNull();
    expect(lastParams()).not.toHaveProperty('deviceGroup');
    expect(result.current.allDocuments.map(d => d.id)).toEqual(['b', 'a']);
  });

  it('?kioskGroup=X empareja la tablet: lo recuerda, limpia la URL y filtra la consulta', async () => {
    window.history.replaceState({}, '', '/?kioskGroup=%20Planta3%20');
    const { result } = render();

    await waitFor(() => expect(result.current.kioskGroup).toBe('Planta3'));
    await waitFor(() => expect(lastParams()).toMatchObject({ status: 'PENDING', deviceGroup: 'Planta3' }));
    expect(localStorage.getItem('kiosk_device_group')).toBe('Planta3');
    expect(window.location.search).toBe('');
  });

  it('el grupo recordado se aplica al volver a abrir la tablet', async () => {
    localStorage.setItem('kiosk_device_group', 'UCI');
    const { result } = render();
    await waitFor(() => expect(result.current.loadState).toBe('ready'));
    expect(apiGet.mock.calls.every(c => c[1].params.deviceGroup === 'UCI')).toBe(true);
  });

  it('?kioskGroup= vacío desempareja la tablet', async () => {
    localStorage.setItem('kiosk_device_group', 'UCI');
    window.history.replaceState({}, '', '/?kioskGroup=');
    const { result } = render();

    await waitFor(() => expect(result.current.kioskGroup).toBeNull());
    expect(localStorage.getItem('kiosk_device_group')).toBeNull();
    await waitFor(() => expect(lastParams()).not.toHaveProperty('deviceGroup'));
  });

  it('ignora los documentos nuevos de otro grupo y recarga con los del suyo', async () => {
    localStorage.setItem('kiosk_device_group', 'UCI');
    const { result } = render();
    await waitFor(() => expect(result.current.loadState).toBe('ready'));
    const calls = apiGet.mock.calls.length;

    vi.useFakeTimers();
    emit('document:new', { id: 'otro', status: 'PENDING', deviceGroup: 'Urgencias' });
    emit('document:updated', { id: 'otro', status: 'PENDING', deviceGroup: 'Urgencias' });
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(apiGet).toHaveBeenCalledTimes(calls);
    expect(result.current.newIds.has('otro')).toBe(false);

    emit('document:new', { id: 'mio', status: 'PENDING', deviceGroup: 'UCI' });
    expect(result.current.newIds.has('mio')).toBe(true);
    emit('document:new', { id: 'mio2', status: 'PENDING', deviceGroup: 'UCI' });
    await act(async () => { vi.advanceTimersByTime(1000); });
    // La ráfaga de dos eventos produce una sola recarga
    expect(apiGet).toHaveBeenCalledTimes(calls + 1);
    expect(lastParams()).toMatchObject({ deviceGroup: 'UCI' });
  });

  it('quita sin recargar los documentos completados, cancelados o caducados', async () => {
    apiGet.mockResolvedValue({ data: [doc('a', null), doc('b', null), doc('c', null)] });
    const { result } = render();
    await waitFor(() => expect(result.current.allDocuments).toHaveLength(3));
    const calls = apiGet.mock.calls.length;

    emit('document:completed', { id: 'a', status: 'COMPLETED', deviceGroup: null });
    emit('document:updated', { id: 'b', status: 'CANCELLED', deviceGroup: null });
    emit('document:locked', { id: 'c', status: 'PROCESSING', deviceGroup: null });

    expect(result.current.allDocuments.map(d => [d.id, d.status])).toEqual([['c', 'PROCESSING']]);
    expect(apiGet).toHaveBeenCalledTimes(calls);
  });
});
