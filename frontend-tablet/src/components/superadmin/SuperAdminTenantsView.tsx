import React, { useState, useEffect } from 'react';
import api, { API_BASE } from '../../lib/api';
import { apiErrorMessage } from '../../lib/api-error';
import { Building2, Plus, Trash2, ArrowRight, Loader2 } from 'lucide-react';
import { useTenant } from '../../contexts/TenantContext';
import { notify } from '../../lib/notify';
import type { SuperAdminTenant } from '../../types';

export const SuperAdminTenantsView: React.FC = () => {
  const [tenants, setTenants] = useState<SuperAdminTenant[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const { setTenant } = useTenant();

  const fetchTenants = async () => {
    setIsLoading(true);
    try {
      // DUP-10: el cliente común pone el token y trata el 401 (antes axios directo, con el token a mano)
      const res = await api.get<SuperAdminTenant[]>(`${API_BASE}/api/superadmin/tenants`);
      setTenants(res.data);
    } catch (err) {
      console.error(err);
      notify.error(apiErrorMessage(err, 'Error al cargar departamentos'));
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchTenants();
  }, []);

  const handleImpersonate = (tenantId: string, tenantName: string) => {
    // The superadmin token is already in localStorage.
    // We just set the tenant ID in context. 
    // App.tsx will automatically render AppLayout for this tenant.
    // The API interceptor (which we must ensure) will need to send X-Impersonate-Tenant-Id if role is SUPERADMIN
    setTenant(tenantId, tenantName);
  };

  return (
    <div className="p-8 max-w-6xl mx-auto h-full overflow-y-auto">
      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-3xl font-bold text-text-primary">Departamentos</h1>
          <p className="text-text-secondary mt-1">Gestión global de inquilinos del hospital</p>
        </div>
        <button
          className="flex items-center gap-2 bg-purple-600 hover:bg-purple-700 text-white px-4 py-2 rounded-xl transition-colors font-medium shadow-sm"
          onClick={() => notify.info('Crear departamento: pendiente de implementar.')}
        >
          <Plus size={20} />
          Nuevo Departamento
        </button>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-12"><Loader2 className="animate-spin text-purple-600" size={32} /></div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {tenants.map(t => (
            <div key={t.id} className="bg-surface-base border border-brand-200 rounded-2xl p-6 shadow-sm flex flex-col">
              <div className="flex items-start justify-between mb-4">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 bg-brand-50 rounded-xl flex items-center justify-center text-brand-500">
                    <Building2 size={24} />
                  </div>
                  <div>
                    <h3 className="font-bold text-lg text-text-primary">{t.name}</h3>
                    <span className="text-xs text-text-secondary font-mono">{t.slug}</span>
                  </div>
                </div>
              </div>
              
              <div className="flex items-center justify-between text-sm text-text-secondary mb-6">
                <span>{t._count?.documents || 0} docs</span>
                <span>{t._count?.users || 0} usuarios</span>
                <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${t.isActive ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                  {t.isActive ? 'Activo' : 'Inactivo'}
                </span>
              </div>

              <div className="mt-auto flex items-center gap-2">
                <button
                  onClick={() => handleImpersonate(t.id, t.name)}
                  className="flex-1 flex items-center justify-center gap-2 bg-brand-50 hover:bg-brand-100 text-brand-600 py-2 rounded-xl font-medium transition-colors"
                >
                  Gestionar <ArrowRight size={16} />
                </button>
                <button className="p-2 text-text-neutral hover:text-red-500 transition-colors bg-surface-subtle hover:bg-red-50 rounded-xl">
                  <Trash2 size={20} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
