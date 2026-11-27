import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { useTenant } from '../../contexts/TenantContext';
import { API_BASE } from '../../lib/api';
import { Building2, Lock, ShieldAlert, Loader2, Activity, Shield } from 'lucide-react';
import { ForcedSecretChange } from './ForcedSecretChange';
import { apiErrorMessage } from '../../lib/api-error';

/** Igual que TENANT_PASSWORD_MIN_LENGTH del servidor (backend/src/constants.ts) */
const TENANT_PASSWORD_MIN_LENGTH = 10;

interface TenantLoginResponse {
  id: string;
  name: string;
  slug: string;
  deviceToken?: string;
  tabletId?: string;
  mustChangeSecret?: boolean;
}

interface DepartmentLoginProps {
  onGlobalAccess?: () => void;
}

export const DepartmentLogin: React.FC<DepartmentLoginProps> = ({ onGlobalAccess }) => {
  const { setTenant } = useTenant();
  const [slug, setSlug] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [departments, setDepartments] = useState<{ id: string; name: string; slug: string; logoUrl?: string }[]>([]);
  const [globalSettings, setGlobalSettings] = useState<{ global_center_name?: string; global_logo_url?: string }>({});
  // H-1: contraseña del departamento pendiente de cambio (la fijó un administrador)
  const [pendingChange, setPendingChange] = useState<{ slug: string; password: string; name: string } | null>(null);

  const completeLogin = (data: TenantLoginResponse) => {
    // H-2: identidad de la tablet asignada por el servidor (va dentro del token de dispositivo)
    if (data.tabletId) localStorage.setItem('device_tablet_id', data.tabletId);
    setTenant(data.id, data.name, data.deviceToken);
  };

  useEffect(() => {
    axios.get(`${API_BASE}/api/tenants/public`)
      .then(res => {
        setDepartments(res.data);
        if (res.data.length > 0) {
          setSlug(res.data[0].slug);
        }
      })
      .catch(err => console.error('Error fetching departments:', err));

    axios.get(`${API_BASE}/api/tenants/global-settings`)
      .then(res => setGlobalSettings(res.data))
      .catch(err => console.error('Error fetching global settings:', err));
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!slug || !password) {
      setError('Por favor, introduzca el código y la contraseña');
      return;
    }

    setError(null);
    setIsLoading(true);

    try {
      const normalizedSlug = slug.trim().toLowerCase();
      const response = await axios.post<TenantLoginResponse>(`${API_BASE}/api/tenants/login`, {
        slug: normalizedSlug,
        password,
        // C1: la tablet presenta la identidad que le dio el servidor para conservarla en el inventario
        deviceId: localStorage.getItem('device_tablet_id') ?? undefined,
      });

      if (response.data.mustChangeSecret) {
        setPendingChange({ slug: normalizedSlug, password, name: response.data.name });
        return;
      }
      completeLogin(response.data);
    } catch (err: unknown) {
      setError(apiErrorMessage(err, 'Error al conectar con el servidor. Inténtalo de nuevo.'));
    } finally {
      setIsLoading(false);
    }
  };

  if (pendingChange) {
    return (
      <ForcedSecretChange
        kind="password"
        title="Cambie la contraseña del departamento"
        subtitle={`${pendingChange.name}: la contraseña actual es la inicial o la fijó un administrador. Elija una nueva para conectar las tablets.`}
        rule={`Al menos ${TENANT_PASSWORD_MIN_LENGTH} caracteres.`}
        validate={(value) => (value.length >= TENANT_PASSWORD_MIN_LENGTH ? null : `La contraseña debe tener al menos ${TENANT_PASSWORD_MIN_LENGTH} caracteres.`)}
        currentSecret={pendingChange.password}
        onSubmit={async (currentPassword, newPassword) => {
          const { data } = await axios.post<TenantLoginResponse>(`${API_BASE}/api/tenants/change-password`, {
            slug: pendingChange.slug, currentPassword, newPassword, deviceId: localStorage.getItem('device_tablet_id') ?? undefined,
          });
          setPendingChange(null);
          setPassword('');
          completeLogin(data);
        }}
        onCancel={() => { setPendingChange(null); setPassword(''); }}
        cancelLabel="Volver"
      />
    );
  }

  return (
    <div className="min-h-screen bg-canvas dark:bg-surface-dark flex flex-col items-center justify-center p-4">

      <div className="w-full max-w-md animate-[slideIn_0.5s_ease-out]">
        <div className="text-center mb-10">
          {globalSettings.global_logo_url ? (
            <div className="flex justify-center mb-6">
              <img 
                src={globalSettings.global_logo_url} 
                alt="Logo Centro" 
                className="max-h-20 object-contain drop-shadow-md" 
                onError={(e) => {
                  e.currentTarget.style.display = 'none';
                  e.currentTarget.parentElement?.classList.add('hidden');
                }}
              />
            </div>
          ) : (
            <div className="inline-flex items-center justify-center w-20 h-20 rounded-xl bg-brand-500 mb-6">
              <Activity className="w-10 h-10 text-white" />
            </div>
          )}
          <h1 className="text-4xl font-display font-normal text-text-primary dark:text-white mb-1" style={{ letterSpacing: '-1px' }}>FirmaClínica</h1>
          {globalSettings.global_center_name && (
            <p className="text-lg text-text-secondary font-medium mt-2">
              {globalSettings.global_center_name}
            </p>
          )}
        </div>

        <form onSubmit={handleLogin} className="bg-surface-card dark:bg-surface-dark-elevated border border-hairline dark:border-hairline/20 rounded-xl p-8 sm:p-10">


          {error && (
            <div className="bg-status-error/10 border border-status-error/30 rounded-xl p-4 mb-6 flex items-start gap-3">
              <ShieldAlert className="w-5 h-5 text-status-error shrink-0 mt-0.5" />
              <p className="text-status-error text-sm font-medium">{error}</p>
            </div>
          )}

          <div className="space-y-5">
            <div>
              <label className="block text-sm font-semibold text-text-primary dark:text-white mb-2">Departamento</label>
              <div className="relative group">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                  <Building2 className="h-[18px] w-[18px] text-text-neutral group-focus-within:text-brand-500 transition-colors" />
                </div>
                <select
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  className="w-full pl-11 pr-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md text-sm text-text-primary dark:text-white focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/12 transition-colors appearance-none"
                >
                  {departments.length === 0 && <option value="">Cargando departamentos...</option>}
                  {departments.map(dept => (
                    <option key={dept.id} value={dept.slug}>
                      {dept.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-sm font-semibold text-text-primary dark:text-white mb-2">Contraseña</label>
              <div className="relative group">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                  <Lock className="h-[18px] w-[18px] text-text-neutral group-focus-within:text-brand-500 transition-colors" />
                </div>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full pl-11 pr-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md text-sm text-text-primary dark:text-white placeholder-text-neutral focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/12 transition-colors"
                  placeholder="••••••••"
                />
              </div>
            </div>
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="w-full mt-8 bg-brand-500 hover:bg-brand-600 text-white font-semibold py-3 px-6 rounded-full transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isLoading ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" />
                Conectando...
              </>
            ) : (
              'Conectar'
            )}
          </button>
        </form>

        <div className="text-center mt-8 text-text-neutral text-sm">
          &copy; {new Date().getFullYear()} Clinical-Print-Air Enterprise
          <div className="text-xs opacity-60 mt-1 mb-6">powered by DeltaID</div>
          
          {onGlobalAccess && (
            <button
              onClick={onGlobalAccess}
              className="inline-flex items-center gap-1 text-xs text-text-neutral hover:text-text-primary transition-colors bg-surface-subtle py-1.5 px-3 rounded-md"
            >
              <Shield size={12} />
              Acceso Administrador
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
