import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEditorIdle } from '../features/signatures/hooks/useEditorIdle';
import api from '../lib/api';

/**
 * Inactividad en el editor de firma. Prueba local de la fase 10: con una firma ya en la cola sin conexión, la
 * inactividad liberaba la reserva y el servidor rechazaba la firma al reenviarla (409).
 */
const professional = { mode: { kind: 'professional' }, finish: vi.fn() } as unknown as Parameters<typeof useEditorIdle>[2];

describe('useEditorIdle', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('sin firmar: a los 60 s (+5 de aviso) libera la reserva y cierra', async () => {
    const del = vi.spyOn(api, 'delete').mockResolvedValue({});
    const onClose = vi.fn();
    renderHook(() => useEditorIdle('doc-1', onClose, professional, false, false));
    await vi.advanceTimersByTimeAsync(70_000);
    expect(del).toHaveBeenCalledWith('/api/documents/doc-1/claim');
    expect(onClose).toHaveBeenCalled();
  });

  it('con la firma enviada o encolada: cierra sin liberar la reserva', async () => {
    const del = vi.spyOn(api, 'delete').mockResolvedValue({});
    const onClose = vi.fn();
    renderHook(() => useEditorIdle('doc-1', onClose, professional, false, true));
    await vi.advanceTimersByTimeAsync(70_000);
    expect(onClose).toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
  });
});
