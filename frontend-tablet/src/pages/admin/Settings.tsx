import { useState } from 'react';
import { ArrowLeft, Building2, Users, MonitorSmartphone, Server, ShieldCheck, Palette, ScrollText } from 'lucide-react';
import { useTenant } from '../../contexts/TenantContext';
import { UserManagement } from '../../components/admin/UserManagement';
import { DepartmentMasterPanel } from '../../components/admin/DepartmentMasterPanel';
import { DeviceMappingManagement } from '../../components/admin/DeviceMappingManagement';
import { IntegrationManagement } from '../../components/admin/IntegrationManagement';
import { TenantProfileManagement } from '../../components/admin/TenantProfileManagement';
import { GeneralSettingsTab } from '../../components/admin/GeneralSettingsTab';
import { TwoFactorSettings } from '../../components/admin/TwoFactorSettings';
import { DataSubjectRights } from '../../components/admin/DataSubjectRights';
import { DeviceInventory } from '../../components/admin/DeviceInventory';
import { AuditLogViewer } from '../../components/admin/AuditLogViewer';
import { ROLES } from '../../types';
import { useSession } from '../../contexts/AuthContext';

export type SettingsTab = 'general' | 'appearance' | 'departments' | 'users' | 'devices' | 'integrations' | 'audit';

interface SettingsProps {
  onBack: () => void;
  onLogout: () => void;
  initialTab?: SettingsTab;
}

export function Settings({ onBack, onLogout, initialTab = 'general' }: SettingsProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const { tenantName } = useTenant();

  // ── Session ──────────────────────────────────────────────────────────
  // SPA-5: el rol viene del login (respuesta del servidor), no de pedir la lista entera de usuarios. Solo decide
  // qué pestañas se ven: cada acción la vuelve a autorizar el servidor.
  const session = useSession();
  const loggedOperatorId = session.loggedOperatorId ?? '';
  const currentUserRole = session.loggedOperatorRole;
  const isAdmin = currentUserRole === ROLES.IT;
  // El registro de auditoría es solo para IT (el servidor responde 403 a cualquier otro rol)
  const isIT = isAdmin || currentUserRole === ROLES.SUPERADMIN;

  const tabs = [
    { id: 'general', label: 'Seguridad y Firma', icon: <ShieldCheck size={20} /> },
    { id: 'appearance', label: 'Apariencia', icon: <Palette size={20} /> },
    { id: 'departments', label: 'Departamentos', icon: <Building2 size={20} />, adminOnly: true },
    { id: 'users', label: 'Usuarios', icon: <Users size={20} /> },
    { id: 'devices', label: 'Dispositivos', icon: <MonitorSmartphone size={20} />, adminOnly: true },
    { id: 'integrations', label: 'Integraciones', icon: <Server size={20} />, adminOnly: true },
    { id: 'audit', label: 'Auditoría', icon: <ScrollText size={20} />, itOnly: true },
  ];

  return (
    <div className="flex h-full bg-surface-soft dark:bg-surface-dark font-sans w-full">

      {/* Sidebar */}
      <div className="w-72 bg-white dark:bg-surface-dark-elevated border-r border-hairline dark:border-hairline/30 flex flex-col h-full shrink-0">
        <div className="p-6 border-b border-hairline dark:border-hairline/30">
          <button
            onClick={onBack}
            className="inline-flex items-center gap-2 text-text-secondary hover:text-ink dark:text-text-neutral dark:hover:text-white transition-colors font-medium text-sm mb-4"
          >
            <ArrowLeft size={16} /> Volver a la Bandeja
          </button>
          <h1 className="text-2xl font-bold text-ink dark:text-white">Configuración</h1>
          <p className="text-text-secondary text-sm mt-1">Gestión del sistema</p>
        </div>

        <nav className="flex-1 overflow-y-auto p-4 space-y-2">
          {tabs.filter(t => (!t.adminOnly || isAdmin) && (!t.itOnly || isIT)).map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as SettingsTab)}
              className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all font-medium text-left ${activeTab === tab.id
                  ? 'bg-brand-500/10 text-brand-600 dark:text-brand-400'
                  : 'text-text-secondary hover:bg-surface-soft dark:hover:bg-surface-dark'
                }`}
            >
              {tab.icon}
              {tab.label}
            </button>
          ))}
        </nav>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 overflow-y-auto p-8 lg:p-12 pb-32">
        <div className="max-w-5xl mx-auto">

          {/* General (Security & Certs) */}
          {activeTab === 'general' && (
            <>
              {/* E2: verificación en dos pasos de la cuenta de IT (primero: puede ser obligatoria) */}
              {isAdmin && <TwoFactorSettings />}
              <GeneralSettingsTab isAdmin={isAdmin} tenantName={tenantName || ''} />
            </>
          )}

          {/* Apariencia */}
          {activeTab === 'appearance' && (
            <div className="animate-[fadeIn_0.3s_ease-out]">
              <TenantProfileManagement />
            </div>
          )}

          {/* Departamentos */}
          {activeTab === 'departments' && isAdmin && (
            <div className="animate-[fadeIn_0.3s_ease-out]">
              <DepartmentMasterPanel />
            </div>
          )}

          {/* Usuarios */}
          {activeTab === 'users' && (
            <div className="animate-[fadeIn_0.3s_ease-out]">
              <UserManagement
                isAdmin={isAdmin}
                loggedOperatorId={loggedOperatorId}
                currentUserRole={currentUserRole}
                onLogout={onLogout}
              />
            </div>
          )}

          {/* Dispositivos */}
          {activeTab === 'devices' && isAdmin && (
            <div className="animate-[fadeIn_0.3s_ease-out]">
              <DeviceInventory />
              <DeviceMappingManagement />
            </div>
          )}

          {/* Integraciones */}
          {activeTab === 'integrations' && isAdmin && (
            <div className="animate-[fadeIn_0.3s_ease-out]">
              <IntegrationManagement />
            </div>
          )}

          {/* Auditoría */}
          {activeTab === 'audit' && isIT && (
            <div className="animate-[fadeIn_0.3s_ease-out]">
              <AuditLogViewer />
              {/* F3: derechos del paciente (acceso; la supresión espera al plazo de conservación) */}
              <DataSubjectRights />
            </div>
          )}

        </div>
      </div>
    </div>
  );
}
