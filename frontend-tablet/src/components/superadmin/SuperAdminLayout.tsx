import React, { useEffect, useState } from 'react';
import { SuperAdminTenantsView } from './SuperAdminTenantsView';
import { SuperAdminTsaView } from './SuperAdminTsaView';
import { SuperAdminSealCertificateView } from './SuperAdminSealCertificateView';
import { SuperAdminGlobalTemplatesView } from './SuperAdminGlobalTemplatesView';
import { SuperAdminAccountsView } from './SuperAdminAccountsView';
import { TwoFactorSettings } from '../it/TwoFactorSettings';
import api from '../../lib/api';
import { Shield, LayoutDashboard, FileText, LogOut, Clock, ShieldCheck, FileKey2, UserCog } from 'lucide-react';
interface SuperAdminLayoutProps {
  /** El de App: con una segunda instancia de useAuth, cerrar sesión no actualizaba la App (ROB-9). */
  onLogout: () => void;
  loggedOperatorName: string | null;
}

export const SuperAdminLayout: React.FC<SuperAdminLayoutProps> = ({ onLogout: handleLogout, loggedOperatorName }) => {
  const [activeTab, setActiveTab] = useState<'tenants' | 'templates' | 'tsa' | 'certificate' | 'accounts' | 'security'>('tenants');

  // E2: si la instalación exige la verificación en dos pasos y esta cuenta no la tiene, el resto de pantallas
  // responden 403; se abre directamente «Seguridad» para activarla
  useEffect(() => {
    let cancelled = false;
    api.get<{ enabled: boolean; required: boolean }>('/api/superadmin/me/totp')
      .then(({ data }) => { if (!cancelled && data.required && !data.enabled) setActiveTab('security'); })
      .catch(() => { /* sin estado: se queda en Departamentos */ });
    return () => { cancelled = true; };
  }, []);

  return (
    <div className="flex h-screen bg-brand-50">
      {/* Sidebar Global */}
      <div className="w-64 bg-surface-dark text-white flex flex-col border-r border-brand-800">
        <div className="p-6">
          <div className="flex items-center gap-3 text-purple-400 mb-2">
            <Shield size={28} />
            <span className="font-bold text-xl tracking-tight text-white">GlobalAdmin</span>
          </div>
          <div className="text-xs text-brand-300 font-medium">Control Central Hospitalario</div>
        </div>

        <nav className="flex-1 px-4 py-4 space-y-2">
          <button
            onClick={() => setActiveTab('tenants')}
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all font-medium ${
              activeTab === 'tenants' ? 'bg-purple-600 text-white shadow-md' : 'text-brand-200 hover:bg-surface-dark-elevated hover:text-white'
            }`}
          >
            <LayoutDashboard size={20} />
            Departamentos
          </button>
          
          <button
            onClick={() => setActiveTab('templates')}
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all font-medium ${
              activeTab === 'templates' ? 'bg-purple-600 text-white shadow-md' : 'text-brand-200 hover:bg-surface-dark-elevated hover:text-white'
            }`}
          >
            <FileText size={20} />
            Plantillas Globales
          </button>

          {/* ADR-0017: TSA de toda la instalación */}
          <button
            onClick={() => setActiveTab('tsa')}
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all font-medium ${
              activeTab === 'tsa' ? 'bg-purple-600 text-white shadow-md' : 'text-brand-200 hover:bg-surface-dark-elevated hover:text-white'
            }`}
          >
            <Clock size={20} />
            Sello de tiempo
          </button>

          {/* ADR-0019: certificado de sello único del hospital */}
          <button
            onClick={() => setActiveTab('certificate')}
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all font-medium ${
              activeTab === 'certificate' ? 'bg-purple-600 text-white shadow-md' : 'text-brand-200 hover:bg-surface-dark-elevated hover:text-white'
            }`}
          >
            <FileKey2 size={20} />
            Certificado de sello
          </button>

          {/* ADR-0018: cuentas SuperAdmin, una por técnico */}
          <button
            onClick={() => setActiveTab('accounts')}
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all font-medium ${
              activeTab === 'accounts' ? 'bg-purple-600 text-white shadow-md' : 'text-brand-200 hover:bg-surface-dark-elevated hover:text-white'
            }`}
          >
            <UserCog size={20} />
            Cuentas SuperAdmin
          </button>

          {/* E2: verificación en dos pasos de la propia cuenta de SuperAdmin */}
          <button
            onClick={() => setActiveTab('security')}
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all font-medium ${
              activeTab === 'security' ? 'bg-purple-600 text-white shadow-md' : 'text-brand-200 hover:bg-surface-dark-elevated hover:text-white'
            }`}
          >
            <ShieldCheck size={20} />
            Seguridad
          </button>
        </nav>

        <div className="p-4 border-t border-brand-800">
          <div className="flex items-center gap-3 px-4 py-3 mb-2">
            <div className="w-8 h-8 rounded-full bg-purple-500/20 text-purple-300 flex items-center justify-center font-bold text-sm">
              S
            </div>
            <div className="flex-1 overflow-hidden text-left">
              <div className="text-sm font-medium text-white truncate">{loggedOperatorName}</div>
              <div className="text-xs text-brand-400">SuperAdministrador</div>
            </div>
          </div>
          <button
            onClick={() => handleLogout()}
            className="w-full flex items-center justify-center gap-2 px-4 py-2 text-sm text-red-400 hover:bg-red-500/10 rounded-lg transition-colors font-medium"
          >
            <LogOut size={16} />
            Cerrar Sesión
          </button>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-hidden">
        {activeTab === 'tenants' && <SuperAdminTenantsView />}
        {activeTab === 'tsa' && <SuperAdminTsaView />}
        {activeTab === 'certificate' && <SuperAdminSealCertificateView />}
        {activeTab === 'accounts' && <SuperAdminAccountsView />}
        {activeTab === 'security' && (
          <div className="p-8 max-w-4xl mx-auto h-full overflow-y-auto">
            <h1 className="text-3xl font-bold text-text-primary">Seguridad</h1>
            <TwoFactorSettings account="superadmin" />
          </div>
        )}
        {activeTab === 'templates' && <SuperAdminGlobalTemplatesView />}
      </div>
    </div>
  );
};
