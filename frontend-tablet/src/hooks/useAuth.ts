import { useState, useCallback, useEffect } from 'react';
import { useTenant } from '../contexts/TenantContext';
import api from '../lib/api';
import { db, clearSessionOfflineData } from '../lib/db';
import { clearSecretChangePending } from '../lib/secret-change';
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
  const [loggedOperatorId, setLoggedOperatorId] = useState<string | null>(localStorage.getItem('current_operator_id'));
  const [loggedOperatorRole, setLoggedOperatorRole] = useState<string | null>(localStorage.getItem('current_operator_role'));
  const [loggedOperatorName, setLoggedOperatorName] = useState<string | null>(localStorage.getItem('current_operator_name'));
  
  const { clearTenant } = useTenant();

  const handleGlobalLogin = useCallback((opId: string, role: string, name: string) => {
    localStorage.setItem('current_operator_id', opId);
    localStorage.setItem('current_operator_role', role);
    localStorage.setItem('current_operator_name', name);
    setLoggedOperatorId(opId);
    setLoggedOperatorRole(role);
    setLoggedOperatorName(name);
    
    // Empujar un nuevo estado al historial para que el botón"Atrás"funcione
    window.history.pushState({ page: 'dashboard' }, 'Dashboard');
  }, []);

  const handleLogout = useCallback(async (options?: { clearDepartment?: boolean }) => {
    // Las firmas offline aún no enviadas se perderían: se avisa antes de vaciar la cola
    const pending = await db.pendingMutations.count().catch(() => 0);
    if (pending > 0 && !window.confirm(
      `Hay ${pending} firma(s) sin sincronizar con el servidor. Si cierra la sesión ahora se perderán.\n\n¿Cerrar sesión de todos modos?`
    )) {
      return;
    }

    // Cierre en el servidor: invalida el token aunque alguien lo hubiera copiado (M5-b).
    // Sin red no se puede; el token caduca igualmente a las 4 h.
    if (localStorage.getItem('auth_token') && localStorage.getItem('current_operator_role') !== ROLES.SUPERADMIN) {
      await api.post('/api/users/logout', undefined, { timeout: 5000 }).catch(() => undefined);
    }
    await clearSessionStorage();

    localStorage.removeItem('auth_token');
    localStorage.removeItem('current_operator_id');
    localStorage.removeItem('current_operator_role');
    localStorage.removeItem('current_operator_name');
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
