import { useState, useCallback, useEffect } from 'react';
import { useTenant } from '../contexts/TenantContext';
import api from '../lib/api';
import { db, clearSessionOfflineData, isLegacyMutation } from '../lib/db';
import { clearSecretChangePending } from '../lib/secret-change';
import { endOperatorSession, sessionStore } from '../lib/session';
import { ROLES } from '../types';

/** Borra Cache Storage y los datos offline ligados a la sesión (M5-a) */
async function clearSessionStorage(): Promise<void> {
  try {
    if ('caches' in window) {
      const names = await caches.keys();
      await Promise.all(names.map(name => caches.delete(name)));
    }
  } catch (err) {
    console.error('[Auth] Error borrando Cache Storage:', err);
  }
  try {
    await clearSessionOfflineData();
  } catch (err) {
    console.error('[Auth] Error vaciando la cola offline:', err);
  }
}

export function useAuth(onLogout?: () => void) {
  const [loggedOperatorId, setLoggedOperatorId] = useState<string | null>(sessionStore.get('current_operator_id'));
  const [loggedOperatorRole, setLoggedOperatorRole] = useState<string | null>(sessionStore.get('current_operator_role'));
  const [loggedOperatorName, setLoggedOperatorName] = useState<string | null>(sessionStore.get('current_operator_name'));
  
  const { clearTenant } = useTenant();

  const handleGlobalLogin = useCallback((opId: string, role: string, name: string) => {
    sessionStore.set('current_operator_id', opId);
    sessionStore.set('current_operator_role', role);
    sessionStore.set('current_operator_name', name);
    setLoggedOperatorId(opId);
    setLoggedOperatorRole(role);
    setLoggedOperatorName(name);
    
    // Empujar un nuevo estado al historial para que el botón"Atrás"funcione
    window.history.pushState({ page: 'dashboard' }, 'Dashboard');
  }, []);

  const handleLogout = useCallback(async (options?: { clearDepartment?: boolean }) => {
    // ADR-0016: las firmas selladas se conservan al cerrar sesión y se envían solas al volver la red. Solo se perderían
    // las de una versión anterior que aún estén en claro (sin clave de la cola): se avisa antes de borrarlas
    const legacy = await db.pendingMutations.filter(isLegacyMutation).count().catch(() => 0);
    if (legacy > 0 && !window.confirm(
      `Hay ${legacy} firma(s) sin sincronizar guardadas con una versión anterior. Si cierra la sesión ahora se perderán.\n\n¿Cerrar sesión de todos modos?`
    )) {
      return;
    }

    // Cierre en el servidor: invalida el token aunque alguien lo hubiera copiado (M5-b).
    // Sin red no se puede; el token caduca igualmente a las 4 h.
    if (sessionStore.get('auth_token') && sessionStore.get('current_operator_role') !== ROLES.SUPERADMIN) {
      await api.post('/api/users/logout', undefined, { timeout: 5000 }).catch(() => undefined);
    }
    await clearSessionStorage();

    endOperatorSession();
    clearSecretChangePending();
    setLoggedOperatorId(null);
    setLoggedOperatorRole(null);
    setLoggedOperatorName(null);
    
    // Solo desvinculamos el departamento si se solicita explícitamente (Dashboard IT)
    if (options?.clearDepartment) {
      clearTenant();
    }
    
    if (onLogout) {
      onLogout();
    }
  }, [onLogout, clearTenant]);

  // Escuchar el evento"Atrás"del navegador (popstate)
  useEffect(() => {
    const handlePopState = () => {
      // Si el usuario le da a Atrás y hay sesión iniciada, hacemos logout
      if (loggedOperatorId) {
        handleLogout();
      }
    };
    
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [loggedOperatorId, handleLogout]);

  // SUPERADMIN solo llega a la vista de un departamento impersonándolo (actúa como IT)
  const isAdmin = loggedOperatorRole === ROLES.IT || loggedOperatorRole === ROLES.SUPERADMIN;

  return {
    loggedOperatorId,
    loggedOperatorRole,
    loggedOperatorName,
    isAdmin,
    handleGlobalLogin,
    handleLogout
  };
}
