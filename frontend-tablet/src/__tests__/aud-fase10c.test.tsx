import { Suspense } from 'react';
import { act, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { lazyView } from '../lib/lazy-view';
import { useClaimDocument } from '../features/documents/hooks/useClaimDocument';
import api from '../lib/api';
import { notify } from '../lib/notify';

/** AUDITORIA fase 10c: pantallas de administración diferidas y reclamo de documentos fuera de App. */
describe('lazyView', () => {
  it('muestra la pantalla cargada', async () => {
    const View = lazyView(() => Promise.resolve(({ name }: { name: string }) => <p>Hola {name}</p>));
    render(<Suspense fallback={null}><View name="IT" /></Suspense>);
    expect(await screen.findByText('Hola IT')).toBeTruthy();
  });

  it('sin red muestra un aviso en lugar de romper la aplicación', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const View = lazyView<Record<string, never>>(() => Promise.reject(new Error('Failed to fetch dynamically imported module')));
    render(<Suspense fallback={null}><View /></Suspense>);
    expect((await screen.findByRole('alert')).textContent).toMatch(/necesita conexión/);
  });
});

describe('useClaimDocument', () => {
  afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

  it('en modo quiosco pide el PIN antes de reclamar', async () => {
    const post = vi.spyOn(api, 'post');
    const { result } = renderHook(() => useClaimDocument(false, 'OP1', vi.fn()));
    await act(() => result.current.selectDocument('doc-1'));
    expect(result.current.docToVerify).toBe('doc-1');
    expect(post).not.toHaveBeenCalled();
  });

  it('reclama con la tablet y el operador y abre el documento con su nonce', async () => {
    localStorage.setItem('device_tablet_id', 'TAB-1');
    vi.spyOn(api, 'post').mockResolvedValue({ data: { document: { id: 'doc-1' }, signNonce: 'n' } });
    const onClaimed = vi.fn();
    const { result } = renderHook(() => useClaimDocument(true, 'OP1', onClaimed));
    await act(() => result.current.selectDocument('doc-1'));
    expect(api.post).toHaveBeenCalledWith('/api/documents/doc-1/claim', { tabletId: 'TAB-1', operatorId: 'OP1' });
    expect(onClaimed).toHaveBeenCalledWith({ id: 'doc-1', signNonce: 'n' });
  });

  it('sin profesional identificado no reclama nada (L2)', async () => {
    const post = vi.spyOn(api, 'post');
    const error = vi.spyOn(notify, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => useClaimDocument(true, null, vi.fn()));
    await act(() => result.current.selectDocument('doc-1'));
    expect(post).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
  });
});
