import { useState, useEffect, useCallback, useRef } from 'react';
import axios from 'axios';
import api, { API_BASE } from '../../../lib/api';
import { socket } from '../../../lib/socket';
import { notify } from '../../../lib/notify';
import type { Document, DocumentEventPayload } from '../../../types/index';
import { DOCUMENT_STATUS, isActiveStatus } from '../../../types';
import { sessionStore } from '../../../lib/session';

const KIOSK_GROUP_KEY = 'kiosk_device_group';
/** Agrupa varios eventos seguidos (p. ej. una ráfaga de subidas) en una sola recarga de la lista. */
const REFETCH_DEBOUNCE_MS = 300;
/** Tiempo que un documento recién llegado conserva la animación de entrada. */
const NEW_HIGHLIGHT_MS = 600;

export type DocumentsLoadState = 'idle' | 'loading' | 'error' | 'ready';

/** Un documento deja la bandeja de pendientes en cuanto está en uno de estos estados. */
const isActive = isActiveStatus;

/**
 * Fuente única de la bandeja de documentos (L1/L4).
 *
 * - Emparejamiento de quiosco: la tablet abierta con `?kioskGroup=X` (ver DeviceMappingManagement) recuerda
 *   su grupo y solo ve los documentos de ese grupo, tanto en la carga como en los eventos de socket.
 *   Sin grupo configurado ve todos los del departamento.
 * - Tiempo real: los eventos solo traen id, estado y grupo. Un documento nuevo o que vuelve a PENDING
 *   provoca una recarga de la lista; uno completado, cancelado o caducado se quita sin recargar.
 */
export function useDocuments(tenantId: string | null, loggedOperatorId: string | null, socketConnected: boolean) {
  const [allDocuments, setAllDocuments] = useState<Document[]>([]);
  const [loadState, setLoadState] = useState<DocumentsLoadState>('idle');
  const [errorMessage, setErrorMessage] = useState('');
  const [newIds, setNewIds] = useState<Set<string>>(new Set());
  const [refreshCounter, setRefreshCounter] = useState<number>(0);

  // ── Enrutamiento Kiosko (Device Pairing) ──
  const [kioskGroup, setKioskGroup] = useState<string | null>(() => {
    try { return localStorage.getItem(KIOSK_GROUP_KEY); } catch { return null; }
  });

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const groupParam = params.get('kioskGroup');
    if (groupParam !== null) {
      const group = groupParam.trim();
      // `?kioskGroup=` vacío desempareja la tablet
      if (group) localStorage.setItem(KIOSK_GROUP_KEY, group); else localStorage.removeItem(KIOSK_GROUP_KEY);
      setKioskGroup(group || null);
      // Limpiar URL param para una experiencia más limpia
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, []);

  const belongsHere = useCallback(
    (deviceGroup: string | null | undefined) => !kioskGroup || deviceGroup === kioskGroup,
    [kioskGroup]
  );

  const fetchDocuments = useCallback((silent = false) => {
    if (!loggedOperatorId || !tenantId) return;
    if (!silent) setLoadState('loading');

    api.get<Document[]>(`${API_BASE}/api/documents`, {
      params: {
        status: DOCUMENT_STATUS.PENDING,
        // SEC-2: el servidor pagina (200 por defecto); la bandeja de pendientes pide el máximo
        limit: 500,
        _t: Date.now(),
        ...(kioskGroup ? { deviceGroup: kioskGroup } : {})
      }
    })
    .then(res => {
      const docs = [...res.data].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      setAllDocuments(docs);
      setLoadState('ready');
    })
    .catch((err: unknown) => {
      console.warn('[useDocuments] No se pudo cargar la lista:', err);
      const serverMsg = axios.isAxiosError(err) ? err.response?.data?.error : undefined;
      const msg = serverMsg || 'Error de red al obtener los documentos. Verifique la conexión con el servidor.';
      // En una recarga silenciosa se conserva la lista que ya había; solo se avisa
      if (!silent) {
        setErrorMessage(msg);
        setLoadState('error');
      }
      notify.error(msg);
    });
  }, [loggedOperatorId, tenantId, kioskGroup]);

  const refetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleRefetch = useCallback(() => {
    if (refetchTimer.current) clearTimeout(refetchTimer.current);
    refetchTimer.current = setTimeout(() => {
      refetchTimer.current = null;
      fetchDocuments(true);
    }, REFETCH_DEBOUNCE_MS);
  }, [fetchDocuments]);
  useEffect(() => () => { if (refetchTimer.current) clearTimeout(refetchTimer.current); }, []);

  // Manejo de BFCache (Back-Forward Cache) y visibilidad para recuperar el WebSocket
  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted && tenantId) {
        if (socket.disconnected && sessionStore.get('auth_token')) socket.connect();
        fetchDocuments(true);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && tenantId) {
        if (socket.disconnected && sessionStore.get('auth_token')) socket.connect();
      }
    };

    window.addEventListener('pageshow', handlePageShow);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('pageshow', handlePageShow);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [tenantId, fetchDocuments]);

  // Al reconectar se recarga: los eventos emitidos durante la desconexión se han perdido
  useEffect(() => {
    if (socketConnected && loggedOperatorId) {
      fetchDocuments(true);
    }
  }, [socketConnected, fetchDocuments, loggedOperatorId]);

  useEffect(() => {
    fetchDocuments();
  }, [fetchDocuments, refreshCounter]);

  const handleRefresh = useCallback(() => {
    setRefreshCounter(prev => prev + 1);
  }, []);

  /** Quita un documento de la bandeja sin recargar (p. ej. tras eliminarlo desde esta tablet). */
  const removeDocument = useCallback((id: string) => {
    setAllDocuments(prev => prev.filter(d => d.id !== id));
  }, []);

  useEffect(() => {
    if (!loggedOperatorId) return;

    function onDocumentNew(payload: DocumentEventPayload) {
      if (!belongsHere(payload.deviceGroup)) return; // documento de otro quiosco
      setNewIds(prev => new Set(prev).add(payload.id));
      setTimeout(() => {
        setNewIds(prev => {
          const next = new Set(prev);
          next.delete(payload.id);
          return next;
        });
      }, NEW_HIGHLIGHT_MS);
      scheduleRefetch();
    }

    function onDocumentLocked(payload: DocumentEventPayload) {
      setAllDocuments(prev => prev.map(doc => doc.id === payload.id ? { ...doc, status: DOCUMENT_STATUS.PROCESSING } : doc));
    }

    function onDocumentUpdated(payload: DocumentEventPayload) {
      if (!isActive(payload.status)) {
        // Cancelado, caducado o completado: fuera de la bandeja
        removeDocument(payload.id);
      } else if (payload.status === DOCUMENT_STATUS.PENDING) {
        // Liberado o con plantilla recién asignada: se piden los datos actualizados
        if (belongsHere(payload.deviceGroup)) scheduleRefetch();
      } else {
        setAllDocuments(prev => prev.map(doc => doc.id === payload.id ? { ...doc, status: DOCUMENT_STATUS.PROCESSING } : doc));
      }
    }

    function onDocumentCompleted(payload: DocumentEventPayload) {
      removeDocument(payload.id);
    }

    socket.on('document:new', onDocumentNew);
    socket.on('document:locked', onDocumentLocked);
    socket.on('document:updated', onDocumentUpdated);
    socket.on('document:completed', onDocumentCompleted);

    return () => {
      socket.off('document:new', onDocumentNew);
      socket.off('document:locked', onDocumentLocked);
      socket.off('document:updated', onDocumentUpdated);
      socket.off('document:completed', onDocumentCompleted);
    };
  }, [loggedOperatorId, belongsHere, scheduleRefetch, removeDocument]);

  return {
    allDocuments,
    loadState,
    errorMessage,
    newIds,
    kioskGroup,
    refreshCounter,
    handleRefresh,
    removeDocument
  };
}
