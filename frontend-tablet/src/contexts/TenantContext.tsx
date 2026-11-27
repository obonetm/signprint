import React, { createContext, useContext, useState } from 'react';
import { sessionStore } from '../lib/session';

interface TenantContextProps {
  tenantId: string | null;
  tenantName: string | null;
  setTenant: (id: string, name: string, deviceToken?: string) => void;
  clearTenant: () => void;
}

const TenantContext = createContext<TenantContextProps | undefined>(undefined);

export const TenantProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [tenantId, setTenantId] = useState<string | null>(sessionStore.get('current_tenant_id'));
  const [tenantName, setTenantName] = useState<string | null>(sessionStore.get('current_tenant_name'));

  const setTenant = (id: string, name: string, deviceToken?: string) => {
    // El token de dispositivo es la credencial real del departamento; el id por sí solo es público
    if (deviceToken) sessionStore.set('device_token', deviceToken);
    sessionStore.set('current_tenant_id', id);
    sessionStore.set('current_tenant_name', name);
    setTenantId(id);
    setTenantName(name);
  };

  const clearTenant = () => {
    sessionStore.remove('current_tenant_id');
    sessionStore.remove('current_tenant_name');
    sessionStore.remove('device_token');
    setTenantId(null);
    setTenantName(null);
  };

  return (
    <TenantContext.Provider value={{ tenantId, tenantName, setTenant, clearTenant }}>
      {children}
    </TenantContext.Provider>
  );
};

export const useTenant = () => {
  const context = useContext(TenantContext);
  if (!context) {
    throw new Error('useTenant debe ser usado dentro de un TenantProvider');
  }
  return context;
};
