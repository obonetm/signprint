import { Eye, X } from 'lucide-react';
import type { Document } from '../../../types/index';
import { useContainerWidth } from '../../signatures/hooks/useContainerWidth';
import { useDocumentEditorPdf } from '../../signatures/hooks/useDocumentEditorPdf';
import { PageNavigator, PdfPageView } from '../../signatures/components/PdfPageView';

interface DocumentPreviewProps {
  document: Document;
  onClose: () => void;
}

/**
 * Vista previa de solo lectura para IT (D3, ADR-0009). IT no reclama documentos para firma: los abre aquí sin
 * bloquearlos (`GET /api/documents/:id/download`, que queda auditado), así que un profesional puede seguir
 * reclamándolo desde otra tablet. Sin campos de firma ni botón de confirmar.
 */
export function DocumentPreview({ document, onClose }: DocumentPreviewProps) {
  const pdf = useDocumentEditorPdf(document);
  const [pdfContainerRef, containerWidth] = useContainerWidth();

  return (
    <div id="document-preview" className="flex flex-col h-full" style={{ backgroundColor: 'var(--surface-bg)' }}>
      <div className="flex items-center justify-between gap-3 px-4 py-3 shrink-0 border-b" style={{ backgroundColor: 'var(--surface-card)', borderColor: 'var(--surface-border)' }}>
        <div className="flex items-center gap-2 min-w-0">
          <Eye size={16} className="text-brand-500 shrink-0" />
          <div className="min-w-0">
            <p className="text-sm font-semibold truncate text-ink">{document.filename}</p>
            <p className="text-xs text-text-secondary">Vista previa de solo lectura: el documento no se bloquea y la firma la hace un profesional sanitario.</p>
          </div>
        </div>
        <button
          id="preview-close"
          onClick={onClose}
          aria-label="Cerrar la vista previa"
          className="inline-flex items-center justify-center w-10 h-10 rounded-full border border-hairline bg-white text-text-secondary hover:bg-surface-soft"
        >
          <X size={18} />
        </button>
      </div>
      <div ref={pdfContainerRef} className="flex-1 overflow-y-auto flex flex-col items-center p-4 bg-surface-soft">
        <PdfPageView
          pdfBlob={pdf.pdfBlob}
          pdfError={pdf.pdfError}
          currentPage={pdf.currentPage}
          containerWidth={containerWidth}
          onLoadSuccess={pdf.onDocumentLoadSuccess}
          onLoadError={pdf.onDocumentLoadError}
        />
        <PageNavigator currentPage={pdf.currentPage} numPages={pdf.numPages} onPrev={pdf.prevPage} onNext={pdf.nextPage} />
      </div>
    </div>
  );
}
