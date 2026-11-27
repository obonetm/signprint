import type { ComponentProps, ReactNode } from 'react';
import { Document as PdfDocument, Page } from 'react-pdf';
import { Loader2, AlertTriangle, ChevronLeft, ChevronRight } from 'lucide-react';
import { pdfDisplayWidth } from '../geometry';

type PdfDocumentProps = ComponentProps<typeof PdfDocument>;

interface PdfPageViewProps {
  pdfBlob: Blob | null;
  pdfError: boolean;
  currentPage: number;
  containerWidth: number;
  onLoadSuccess: PdfDocumentProps['onLoadSuccess'];
  onLoadError: PdfDocumentProps['onLoadError'];
  /** Capa de campos de la plantilla sobre la página (si la hay). */
  overlay?: ReactNode;
}

/** Página del PDF que se firma, con los estados de descarga, proceso y error. */
export function PdfPageView({ pdfBlob, pdfError, currentPage, containerWidth, onLoadSuccess, onLoadError, overlay }: PdfPageViewProps) {
  if (pdfError) {
    return (
      <div className="flex flex-col items-center gap-3 mt-20 p-6 text-center">
        <div className="w-14 h-14 rounded-xl bg-amber-50 dark:bg-amber-900/20 flex items-center justify-center"><AlertTriangle size={24} className="text-amber-400"/></div>
        <p className="text-sm font-semibold text-text-primary dark:text-white">No se pudo cargar el PDF</p>
        <p className="text-xs text-text-secondary dark:text-text-neutral max-w-xs">Verifica que el archivo esté disponible en el servidor.</p>
      </div>
    );
  }
  if (!pdfBlob) {
    return (
      <div className="flex flex-col items-center gap-3 mt-16">
        <Loader2 size={32} className="text-blue-400 animate-spin"/>
        <p className="text-sm text-text-secondary dark:text-text-neutral">Descargando documento del servidor…</p>
      </div>
    );
  }
  return (
    <PdfDocument
      file={pdfBlob}
      onLoadSuccess={onLoadSuccess}
      onLoadError={onLoadError}
      loading={<div className="flex flex-col items-center gap-3 mt-16"><Loader2 size={32} className="text-blue-400 animate-spin"/><p className="text-sm text-text-secondary dark:text-text-neutral">Procesando PDF…</p></div>}
    >
      <div className="relative rounded-lg overflow-hidden bg-white mx-auto">
        <Page
          pageNumber={currentPage}
          width={containerWidth > 0 ? pdfDisplayWidth(containerWidth) : undefined}
          renderTextLayer={false}
          renderAnnotationLayer={false}
          className="bg-white"
        />
        {overlay}
      </div>
    </PdfDocument>
  );
}

interface PageNavigatorProps {
  currentPage: number;
  numPages: number;
  onPrev: () => void;
  onNext: () => void;
}

/** Paso de página (solo con más de una página). */
export function PageNavigator({ currentPage, numPages, onPrev, onNext }: PageNavigatorProps) {
  if (numPages <= 1) return null;
  return (
    <div className="flex items-center gap-3 mt-4 mb-2">
      <button onClick={onPrev} disabled={currentPage === 1} aria-label="Página anterior" className="flex items-center justify-center w-10 h-10 rounded-full bg-white dark:bg-surface-dark-elevated border border-hairline dark:border-hairline/30 disabled:opacity-40 hover:bg-surface-soft dark:hover:bg-surface-dark transition-colors"><ChevronLeft size={18} className="text-text-secondary dark:text-text-muted"/></button>
      <span className="text-xs font-medium text-text-secondary dark:text-text-neutral select-none bg-white dark:bg-surface-dark-elevated px-3 py-1.5 rounded-full border border-hairline dark:border-hairline/30">Pág. {currentPage} de {numPages}</span>
      <button onClick={onNext} disabled={currentPage === numPages} aria-label="Página siguiente" className="flex items-center justify-center w-10 h-10 rounded-full bg-white dark:bg-surface-dark-elevated border border-hairline dark:border-hairline/30 disabled:opacity-40 hover:bg-surface-soft dark:hover:bg-surface-dark transition-colors"><ChevronRight size={18} className="text-text-secondary dark:text-text-muted"/></button>
    </div>
  );
}
