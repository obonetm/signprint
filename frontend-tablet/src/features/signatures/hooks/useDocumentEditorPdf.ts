import { useState, useEffect, useCallback, useRef } from 'react';
import api, { API_BASE } from '../../../lib/api';
import type { Document } from '../../../types';

/** Lo que usamos del documento de pdf.js que entrega react-pdf al cargar. */
interface PdfProxyLike {
  numPages: number;
  getPage(n: number): Promise<{ getTextContent(): Promise<{ items: Array<{ str?: string } | object> }> }>;
}

function buildPdfUrl(doc: Document): string {
  return `${API_BASE}/api/documents/${doc.id}/download`;
}

export function useDocumentEditorPdf(document: Document) {
  const [numPages, setNumPages] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pdfError, setPdfError] = useState<boolean>(false);
  const [pdfBlob, setPdfBlob] = useState<Blob | null>(null);
  /** B3: documento de pdf.js, para leer el texto de una página en voz alta. */
  const pdfRef = useRef<PdfProxyLike | null>(null);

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

  function onDocumentLoadSuccess(pdf: PdfProxyLike) {
    pdfRef.current = pdf;
    setNumPages(pdf.numPages);
    setCurrentPage(1);
    setPdfError(false);
  }

  function onDocumentLoadError(error: Error) {
    console.error('[DocumentEditor] Error cargando PDF:', error);
    setPdfError(true);
  }

  const nextPage = () => setCurrentPage((p) => Math.min(numPages, p + 1));
  const prevPage = () => setCurrentPage((p) => Math.max(1, p - 1));

  /** B3: texto de una página (para la lectura en voz alta). Cadena vacía si el PDF no tiene texto (escaneado). */
  const pageText = useCallback(async (page: number): Promise<string> => {
    const pdf = pdfRef.current;
    if (!pdf) return '';
    const content = await (await pdf.getPage(page)).getTextContent();
    return content.items.map(item => ('str' in item && typeof item.str === 'string' ? item.str : '')).join(' ');
  }, []);

  return {
    numPages,
    currentPage,
    setCurrentPage,
    pdfError,
    pdfBlob,
    onDocumentLoadSuccess,
    onDocumentLoadError,
    nextPage,
    prevPage,
    pageText,
  };
}
