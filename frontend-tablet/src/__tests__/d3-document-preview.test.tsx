import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import api from '../lib/api';
import type { Document } from '../types/index';

// pdf.js no funciona en jsdom: la página se sustituye por un marcador
vi.mock('react-pdf', () => ({
  pdfjs: { GlobalWorkerOptions: {} },
  Document: ({ children }: { children: React.ReactNode }) => <div data-testid="pdf">{children}</div>,
  Page: () => <div data-testid="pdf-page" />,
}));

// jsdom no tiene ResizeObserver (la página se ajusta al ancho del contenedor)
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const { DocumentPreview } = await import('../features/documents/components/DocumentPreview');

const doc = { id: 'doc-1', filename: 'Consentimiento.pdf', status: 'PENDING' } as unknown as Document;

/** D3 (ADR-0009): IT abre los documentos en una vista previa de solo lectura, sin reclamarlos. */
describe('D3 · vista previa de IT', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('descarga el PDF para verlo y nunca reclama el documento', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: new Blob(['%PDF']) });
    const post = vi.spyOn(api, 'post');
    render(<DocumentPreview document={doc} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('pdf-page')).toBeTruthy());
    expect(get).toHaveBeenCalledWith(expect.stringContaining('/api/documents/doc-1/download'), { responseType: 'blob' });
    expect(post).not.toHaveBeenCalled();
    expect(screen.getByText('Consentimiento.pdf')).toBeTruthy();
  });

  it('no ofrece firmar: sin lienzo de firma ni botón de confirmar', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: new Blob(['%PDF']) });
    const { container } = render(<DocumentPreview document={doc} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('pdf-page')).toBeTruthy());
    expect(container.querySelector('canvas')).toBeNull();
    expect(container.querySelector('#btn-confirm-sign')).toBeNull();
  });

  it('cerrar vuelve a la bandeja', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: new Blob(['%PDF']) });
    const onClose = vi.fn();
    render(<DocumentPreview document={doc} onClose={onClose} />);
    fireEvent.click(screen.getByLabelText('Cerrar la vista previa'));
    expect(onClose).toHaveBeenCalled();
  });
});
