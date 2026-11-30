import { useState, useEffect, useRef } from 'react';
import { db, type ConflictMutation } from '../lib/db';
import { useLiveQuery } from 'dexie-react-hooks';
import { expireStaleQueue, requestSignatureSync, sealLegacyPending } from '../features/signatures/services/SignatureSyncService';
import { refreshOfflineQueueKey } from '../lib/offline-queue';
import { handleDeviceBlocked } from '../lib/device-blocked';
import { notify } from '../lib/notify';
import { sessionStore } from '../lib/session';

interface NetworkSyncState {
  isOnline: boolean;
  pendingCount: number;
  isSyncing: boolean;
  /** Firmas que el servidor rechazó al reenviarlas (p. ej. el documento ya no estaba reservado). */
  conflicts: ConflictMutation[];
  /** El profesional ha visto los conflictos: se borran (solo contienen el documento y el motivo). */
  dismissConflicts: () => Promise<void>;
}

/** Cada cuánto se reintenta mientras haya firmas pendientes (con wifi pero el servidor caído no hay evento 'online'). */
const RETRY_INTERVAL_MS = 60_000;
/** T-07.2: cada cuánto se revisa la caducidad de la cola. */
const EXPIRY_INTERVAL_MS = 15 * 60_000;

/**
 * Estado de la red y de la cola de firmas pendientes (ROB-7).
 * Pide al service worker que reenvíe la cola al volver la conexión, al volver la app a primer plano y cada
 * minuto mientras haya pendientes: Background Sync no existe en Safari/iPadOS ni en Firefox.
 */
export function useNetworkSync(): NetworkSyncState {
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);

  // Observar reactivamente la cola y los conflictos en Dexie
  const pendingCount = useLiveQuery(() => db.pendingMutations.count(), []) ?? 0;
  const conflicts = useLiveQuery(() => db.conflictMutations.toArray(), []) ?? [];
  const pendingRef = useRef(pendingCount);
  useEffect(() => { pendingRef.current = pendingCount; }, [pendingCount]);

  useEffect(() => {
    let authWarned = false;

    const syncNow = async () => {
      const token = sessionStore.get('auth_token');
      const currentTenant = sessionStore.get('current_tenant_id');
      const currentOperator = sessionStore.get('current_operator_id');
      // ADR-0016: con sesión y red, la tablet guarda (o renueva) la clave pública de la cola para poder firmar sin conexión
      if (token && navigator.onLine) await refreshOfflineQueueKey();
      await expireStaleQueue(); // T-07.2: lo que el servidor ya no aceptaría pasa a conflictos sin enviarlo
      const count = await db.pendingMutations.count();
      if (count === 0) return;
      // Firmas de una versión anterior en claro: se sellan ahora y desaparece la copia legible
      await sealLegacyPending();
      // El token de dispositivo de las firmas del departamento actual (el service worker no puede leer localStorage)
      const deviceToken = sessionStore.get('device_token') ?? undefined;
      if (currentTenant && deviceToken) {
        await db.pendingMutations.filter(m => m.tenantId === currentTenant).modify({ deviceToken });
      }
      // Firmas antiguas aún sin sellar: renovar el JWT, solo de ESTE profesional (el servidor exige que firme quien reclamó)
      if (token && currentTenant && currentOperator) {
        await db.pendingMutations
          .filter(m => !m.sealed && m.tenantId === currentTenant && m.operatorId === currentOperator)
          .modify({ authToken: token });
      }
      setIsSyncing(true);
      await requestSignatureSync().catch((err: unknown) => console.error('[NetworkSync] No se pudo pedir la sincronización:', err));
    };

    const handleOnline = () => { setIsOnline(true); void syncNow(); };
    const handleOffline = () => setIsOnline(false);
    const handleVisible = () => { if (document.visibilityState === 'visible') void syncNow(); };

    // Mensajes del service worker al terminar
    const handleMessage = (event: MessageEvent) => {
      if (event.data?.type === 'SYNC_COMPLETE') setIsSyncing(false);
      // T-07.5: el servidor dice que la tablet está bloqueada: el service worker ya vació la cola
      if (event.data?.type === 'DEVICE_BLOCKED') void handleDeviceBlocked();
      if (event.data?.type === 'SYNC_AUTH_REQUIRED') {
        setIsSyncing(false);
        // Antes solo se apagaba el indicador: el profesional no sabía que debía volver a entrar
        if (!authWarned) {
          authWarned = true;
          notify.info(`Hay ${event.data.count ?? ''} firma(s) pendientes de enviar: el profesional que las hizo debe volver a iniciar sesión en esta tablet.`);
        }
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisible);
    navigator.serviceWorker?.addEventListener('message', handleMessage);
    const timer = setInterval(() => { if (pendingRef.current > 0 && navigator.onLine) void syncNow(); }, RETRY_INTERVAL_MS);
    // T-07.2: también sin red, la cola caducada se aparta cada 15 min (y al abrir la aplicación)
    const expiryTimer = setInterval(() => { void expireStaleQueue(); }, EXPIRY_INTERVAL_MS);

    // Al abrir la aplicación, por si quedaron firmas de una sesión anterior
    if (navigator.onLine) void syncNow(); else void expireStaleQueue();

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisible);
      navigator.serviceWorker?.removeEventListener('message', handleMessage);
      clearInterval(timer);
      clearInterval(expiryTimer);
    };
  }, []);

  // Si la cola baja a 0, la sincronización terminó (enviadas o apartadas a conflictos)
  useEffect(() => {
    if (pendingCount === 0) setIsSyncing(false);
  }, [pendingCount]);

  const dismissConflicts = async () => { await db.conflictMutations.clear(); };

  return { isOnline, pendingCount, isSyncing, conflicts, dismissConflicts };
}
