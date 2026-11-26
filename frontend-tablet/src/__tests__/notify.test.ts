import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Notice } from '../lib/notify';

// Estado de módulo: se reimporta en cada test para empezar sin avisos
async function load() {
  vi.resetModules();
  return import('../lib/notify');
}

describe('avisos no bloqueantes (L2)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('publica el aviso a los suscriptores y lo quita a los 5 s', async () => {
    const { notify, subscribeNotices } = await load();
    let current: Notice[] = [];
    subscribeNotices(n => { current = n; });

    notify.error('Sin conexión');
    expect(current).toEqual([expect.objectContaining({ kind: 'error', message: 'Sin conexión' })]);

    vi.advanceTimersByTime(4999);
    expect(current).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(current).toHaveLength(0);
  });

  it('no apila el mismo aviso repetido', async () => {
    const { notify, subscribeNotices } = await load();
    let current: Notice[] = [];
    subscribeNotices(n => { current = n; });

    notify.error('Error de red');
    notify.error('Error de red');
    notify.info('Error de red');
    expect(current.map(n => n.kind)).toEqual(['error', 'info']);
  });

  it('muestra como máximo los 4 últimos', async () => {
    const { notify, subscribeNotices } = await load();
    let current: Notice[] = [];
    subscribeNotices(n => { current = n; });

    for (let i = 1; i <= 6; i++) notify.success(`aviso ${i}`);
    expect(current.map(n => n.message)).toEqual(['aviso 3', 'aviso 4', 'aviso 5', 'aviso 6']);
  });

  it('dismissNotice lo quita y la baja de la suscripción deja de notificar', async () => {
    const { notify, subscribeNotices, dismissNotice } = await load();
    const listener = vi.fn();
    const unsubscribe = subscribeNotices(listener);
    expect(listener).toHaveBeenLastCalledWith([]);

    notify.info('hola');
    const [{ id }] = listener.mock.lastCall![0] as Notice[];
    dismissNotice(id);
    expect(listener).toHaveBeenLastCalledWith([]);

    unsubscribe();
    listener.mockClear();
    notify.info('otra');
    expect(listener).not.toHaveBeenCalled();
  });
});
