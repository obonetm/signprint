import { useState, useEffect } from 'react';
import api, { API_BASE } from '../../../lib/api';
import type { Document } from '../../../types';


function buildPdfUrl(doc: Document): string {
  return `${API_BASE}/api/documents/${doc.id}/download`;
}

export function useDocumentEditorPdf(document: Document) {
  const [numPages, setNumPages] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pdfError, setPdfError] = useState<boolean>(false);
  const [pdfBlob, setPdfBlob] = useState<Blob | null>(null);

  useEffect(() => {
    let active = true;
    api.get<Blob>(buildPdfUrl(document), { responseType: 'blob' })
      .then((res) => {
        if (active) setPdfBlob(res.data);
      })
      .catch((err: unknown) => {
        console.error('Error fetching PDF blob:', err);
        if (active) setPdfError(true);
      });
    return () => { active = false; };
  }, [document]);

  function onDocumentLoadSuccess({ numPages }: { numPages: number }) {
    setNumPages(numPages);
    setCurrentPage(1);
    setPdfError(false);
  }

  function onDocumentLoadError(error: Error) {
    console.error('[DocumentEditor] Error cargando PDF:', error);
    setPdfError(true);
  }

  const nextPage = () => setCurrentPage((p) => Math.min(numPages, p + 1));
  const prevPage = () => setCurrentPage((p) => Math.max(1, p - 1));

  return {
    numPages,
    currentPage,
    pdfError,
    pdfBlob,
    onDocumentLoadSuccess,
    onDocumentLoadError,
    nextPage,
    prevPage,
  };
}
