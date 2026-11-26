import { useState, useEffect } from 'react';
import { db } from '../lib/db';
import { useLiveQuery } from 'dexie-react-hooks';
import type { ServiceWorkerRegistrationWithSync } from '../types';

interface NetworkSyncState {
  isOnline: boolean;
  pendingCount: number;
  isSyncing: boolean;
}

/**
 * Hook para monitorizar el estado de la red y la cola de sincronización.
 * Cuando la red vuelve, intenta forzar el Background Sync si está disponible.
 */
export function useNetworkSync(): NetworkSyncState {
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);

  // Observar reactivamente la cantidad de mutaciones pendientes en Dexie
  const pendingCount = useLiveQuery(() => db.pendingMutations.count(), []) ?? 0;

  useEffect(() => {
    const handleOnline = async () => {
      setIsOnline(true);
      
      // Si tenemos firmas pendientes, forzamos el sync event al volver online
      const count = await db.pendingMutations.count();

      // Renovar el token de las firmas pendientes del profesional actual (el original puede haber caducado)
      const token = localStorage.getItem('auth_token');
      const currentTenant = localStorage.getItem('current_tenant_id');
      const currentOperator = localStorage.getItem('current_operator_id');
      if (count > 0 && token && currentTenant && currentOperator) {
        // Solo las firmas de ESTE profesional: el servidor rechaza que firme otro distinto al que reclamó
        await db.pendingMutations
          .filter(m => m.tenantId === currentTenant && m.operatorId === currentOperator)
          .modify({ authToken: token, deviceToken: localStorage.getItem('device_token') ?? undefined });
      }
      if (count > 0 && 'serviceWorker' in navigator && 'SyncManager' in window) {
        try {
          setIsSyncing(true);
          const sw = await navigator.serviceWorker.ready;
          await (sw as ServiceWorkerRegistrationWithSync).sync.register('sync-signatures');
        } catch (err) {
          console.error('[NetworkSync] Error registrando sync:', err);
          setIsSyncing(false);
        }
      }
    };

    const handleOffline = () => setIsOnline(false);

    // Escuchar mensajes del Service Worker para saber cuándo termina la sincronización
    const handleMessage = (event: MessageEvent) => {
      if (event.data?.type === 'SYNC_COMPLETE' || event.data?.type === 'SYNC_AUTH_REQUIRED') {
        setIsSyncing(false);
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    navigator.serviceWorker?.addEventListener('message', handleMessage);

    // Initial check (in case SW synced while we were mounting)
    if (navigator.onLine && pendingCount > 0) {
      handleOnline();
    }

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      navigator.serviceWorker?.removeEventListener('message', handleMessage);
    };
  }, [pendingCount]);

  // Si la cola baja a 0, la sincronización terminó exitosamente o falló por OCC
  useEffect(() => {
    if (pendingCount === 0) {
      setIsSyncing(false);
    }
  }, [pendingCount]);

  return { isOnline, pendingCount, isSyncing };
}
