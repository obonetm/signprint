import { useState, useEffect, useCallback } from 'react';
import axios from 'axios';
import api, { API_BASE } from '../../../lib/api';
import type { Document, AuditLog } from '../../../types';
import { notify } from '../../../lib/notify';
import { DOCUMENT_STATUS } from '../../../types';
import { isPinRequiredError, loadRequirePinSetting } from '../../../lib/signed-docs-pin';


export function useSignedDocuments() {
  const [documents, setDocuments] = useState<Document[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [pendingAction, setPendingAction] = useState<{type: 'view' | 'delete', doc: Document} | null>(null);

  // Filtros
  const [searchTerm, setSearchTerm] = useState('');
  const [templateFilter, setTemplateFilter] = useState('');
  const [pcFilter, setPcFilter] = useState('');
  const [operatorFilter, setOperatorFilter] = useState('');

  // SEC-2: el servidor devuelve los documentos por páginas; el cursor de la siguiente llega en X-Next-Cursor
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  // SEC-7: el ajuste lo guarda y lo valida el servidor; aquí solo sirve para pedir el PIN antes de la acción
  const [requirePin, setRequirePin] = useState(false);
  useEffect(() => {
    loadRequirePinSetting().then(s => setRequirePin(s.enabled)).catch(() => { /* si falla, el servidor lo pedirá */ });
  }, []);

  const fetchPage = useCallback(async (cursor: string | null, signal?: AbortSignal) => {
    const response = await api.get<Document[]>(`${API_BASE}/api/documents`, {
      params: { status: DOCUMENT_STATUS.COMPLETED, ...(cursor ? { cursor } : {}) },
      signal,
    });
    setNextCursor(response.headers['x-next-cursor'] ?? null);
    return response.data;
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchPage(null, controller.signal)
      .then(setDocuments)
      .catch((error: unknown) => {
        if (axios.isCancel(error)) return;
        console.error('Error al cargar documentos firmados:', error);
      })
      .finally(() => setIsLoading(false));
    return () => controller.abort();
  }, [fetchPage]);

  /** Siguiente página del histórico (botón «Cargar más»). */
  const loadMore = useCallback(async () => {
    if (!nextCursor || isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      const more = await fetchPage(nextCursor);
      setDocuments(prev => [...prev, ...more]);
    } catch (error: unknown) {
      console.error('Error al cargar más documentos firmados:', error);
      notify.error('No se pudieron cargar más documentos.');
    } finally {
      setIsLoadingMore(false);
    }
  }, [nextCursor, isLoadingMore, fetchPage]);

  const executeOpenPdf = useCallback(async (doc: Document) => {
    try {
      const url = `${API_BASE}/api/documents/${doc.id}/download`;
      const response = await api.get(url, { responseType: 'blob' });
      const blobUrl = URL.createObjectURL(response.data);
      window.open(blobUrl, '_blank');
      
      setTimeout(() => {
        URL.revokeObjectURL(blobUrl);
      }, 10000);
    } catch (error) {
      if (await isPinRequiredError(error)) {
        setRequirePin(true);
        setPendingAction({ type: 'view', doc });
        return;
      }
      console.error('Error al descargar el documento:', error);
      notify.error('Error al descargar el documento firmado. Verifica tu conexión o sesión.');
    }
  }, []);

  const executeDelete = useCallback(async (doc: Document) => {
    const id = doc.id;
    if (window.confirm('¿Estás seguro de que deseas eliminar este documento? Esta acción no se puede deshacer.')) {
      try {
        await api.delete(`${API_BASE}/api/documents/${id}`);
        setDocuments(docs => docs.filter(doc => doc.id !== id));
      } catch (error) {
        if (await isPinRequiredError(error)) {
          setRequirePin(true);
          setPendingAction({ type: 'delete', doc });
          return;
        }
        console.error('Error al eliminar el documento:', error);
        notify.error('Error al eliminar el documento');
      }
    }
  }, []);

  const handleOpenPdfClick = useCallback((doc: Document) => {
    if (requirePin) {
      setPendingAction({ type: 'view', doc });
    } else {
      executeOpenPdf(doc);
    }
  }, [executeOpenPdf, requirePin]);

  const handleDeleteClick = useCallback((doc: Document) => {
    if (requirePin) {
      setPendingAction({ type: 'delete', doc });
    } else {
      executeDelete(doc);
    }
  }, [executeDelete, requirePin]);

  const handlePinSuccess = useCallback(() => {
    if (pendingAction) {
      if (pendingAction.type === 'view') {
        executeOpenPdf(pendingAction.doc);
      } else if (pendingAction.type === 'delete') {
        executeDelete(pendingAction.doc);
      }
      setPendingAction(null);
    }
  }, [pendingAction, executeOpenPdf, executeDelete]);

  const getOperatorInfo = useCallback((doc: Document) => {
    if (!doc.auditLogs || doc.auditLogs.length === 0) return 'Ninguno';
    
    const signLog = doc.auditLogs.find((l: AuditLog) => l.eventType === 'DOCUMENT_SIGNED');
    if (signLog && signLog.operatorId !== 'SYSTEM') return signLog.operatorId;

    const lockLog = doc.auditLogs.find((l: AuditLog) => l.eventType === 'DOCUMENT_LOCKED');
    if (lockLog && lockLog.operatorId !== 'SYSTEM') return lockLog.operatorId;

    return 'Desconocido';
  }, []);

  const filteredDocuments = documents.filter((doc) => {
    const operator = getOperatorInfo(doc);
    const templateName = doc.template?.name || 'Automática';
    const docText = `${doc.filename} ${templateName} ${doc.originPc} ${operator}`.toLowerCase();
    
    if (searchTerm && !docText.includes(searchTerm.toLowerCase())) return false;
    if (templateFilter && templateName !== templateFilter) return false;
    if (pcFilter && doc.originPc !== pcFilter) return false;
    if (operatorFilter && operator !== operatorFilter) return false;

    return true;
  });

  const uniqueTemplates = Array.from(new Set(documents.map(d => d.template?.name || 'Automática')));
  const uniquePcs = Array.from(new Set(documents.map(d => d.originPc)));
  const uniqueOperators = Array.from(new Set(documents.map(d => getOperatorInfo(d))));

  return {
    documents,
    filteredDocuments,
    isLoading,
    pendingAction,
    setPendingAction,
    searchTerm,
    setSearchTerm,
    templateFilter,
    setTemplateFilter,
    pcFilter,
    setPcFilter,
    operatorFilter,
    setOperatorFilter,
    uniqueTemplates,
    uniquePcs,
    uniqueOperators,
    handleOpenPdfClick,
    handleDeleteClick,
    handlePinSuccess,
    getOperatorInfo,
    hasMore: nextCursor !== null,
    isLoadingMore,
    loadMore
  };
}
