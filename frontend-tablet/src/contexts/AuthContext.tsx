import React, { createContext, useContext } from 'react';
import { useAuth } from '../hooks/useAuth';

/**
 * Sesión del profesional para toda la aplicación (AUDITORIA SPA-5, fase 10c). Antes solo App llamaba a useAuth y
 * el resto de pantallas leían el operador y el rol de localStorage por su cuenta; ahora lo leen de aquí.
 * Va dentro de TenantProvider (cerrar sesión puede desvincular el departamento).
 */
type AuthState = ReturnType<typeof useAuth>;

const AuthContext = createContext<AuthState | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const auth = useAuth();
  return <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>;
};

export const useSession = (): AuthState => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useSession debe usarse dentro de AuthProvider');
  return context;
};
