import { useState, useCallback, useEffect } from 'react';
import { prefetchPublicKey } from './lib/crypto';
import api, { API_BASE } from './lib/api';
import axios from 'axios';
import { AppLayout } from './components/layout/AppLayout';
import { KioskLayout } from './components/layout/KioskLayout';
import { DocumentList } from './components/dashboard/DocumentList';
import { FilterPanel } from './components/dashboard/FilterPanel';
import { DocumentEditor } from './features/signatures/components/DocumentEditor';
import { TemplateBuilder } from './pages/admin/TemplateBuilder';
import { SignedDocumentsList } from './pages/admin/SignedDocumentsList';
import { AuditLogList } from './pages/admin/AuditLogList';
import { Settings as SettingsView } from './pages/admin/Settings';
import { ProfessionalLogin } from './components/auth/ProfessionalLogin';
import { DepartmentLogin } from './components/auth/DepartmentLogin';
import { SuperAdminLogin } from './components/auth/SuperAdminLogin';
import { SuperAdminLayout } from './components/superadmin/SuperAdminLayout';
import { useTenant } from './contexts/TenantContext';
import { LayoutTemplate, FolderCheck, Settings, ClipboardList } from 'lucide-react';
import type { Document } from './types/index';
import { PinVerification } from './components/auth/PinVerification';
import { ForcedSecretChange } from './components/auth/ForcedSecretChange';
import { clearSecretChangePending, isSecretChangePending, MUST_CHANGE_SECRET_EVENT } from './lib/secret-change';
import { isValidPin, PIN_RULE_MESSAGE } from './lib/pin';

// Hooks
import { useAuth } from './hooks/useAuth';
import { useSocket } from './hooks/useSocket';
import { useDocuments } from './hooks/useDocuments';
import { notify } from './lib/notify';
import { ROLES } from './types';

type AppView = 'list' | 'editor' | 'template-builder' | 'signed' | 'settings' | 'audit' | 'it-command-center';


export default function App() {
  const { tenantId } = useTenant();


  const {
    loggedOperatorId,
    loggedOperatorRole,
    loggedOperatorName,
    isAdmin,
    handleGlobalLogin,
    handleLogout
  } = useAuth();

  const { socketConnected } = useSocket(tenantId, !!loggedOperatorId);

  // Cachea la clave pública de cifrado biométrico al iniciar sesión (permite firmar offline)
  useEffect(() => {
    if (loggedOperatorId && tenantId && loggedOperatorRole !== ROLES.SUPERADMIN) {
      prefetchPublicKey();
    }
  }, [loggedOperatorId, tenantId, loggedOperatorRole]);

  const {
    allDocuments,
    loadState,
    errorMessage,
    newIds,
    handleRefresh,
    removeDocument
  } = useDocuments(tenantId, loggedOperatorId, socketConnected);

  const documentListProps = {
    documents: allDocuments,
    loadState,
    errorMessage,
    newIds,
    onRefresh: handleRefresh,
    onRemoved: removeDocument
  };

  const [activeFilter, setActiveFilter] = useState<string | null>(null);
  const [currentView, setCurrentView] = useState<AppView>('list');
  const [selectedDocument, setSelectedDocument] = useState<Document | null>(null);
  const [docToVerify, setDocToVerify] = useState<string | null>(null);

  const handleSelectDocument = useCallback(async (id: string, operatorId?: string) => {
    // Si no es Admin (Kiosko) y no nos han pasado un operatorId, pedir PIN
    if (!isAdmin && !operatorId) {
      setDocToVerify(id);
      return;
    }

    let tabletId = localStorage.getItem('device_tablet_id');
    if (!tabletId) {
      tabletId = `TABLET-${crypto.randomUUID ? crypto.randomUUID().split('-')[0].toUpperCase() : Math.random().toString(36).substring(2, 10).toUpperCase()}`;
      localStorage.setItem('device_tablet_id', tabletId);
    }
    
    // Sin profesional identificado no se reclama ni se firma nada (L2): nunca un operador por defecto
    const finalOperatorId = operatorId || loggedOperatorId || localStorage.getItem('current_operator_id');
    if (!finalOperatorId) {
      notify.error('No hay ningún profesional identificado. Inicie sesión para abrir el documento.');
      setDocToVerify(null);
      return;
    }

    try {
      const { data } = await api.post<{ document: Document; signNonce?: string }>(
        `${API_BASE}/api/documents/${id}/claim`,
        { tabletId, operatorId: finalOperatorId },
        { headers: { 'X-Operator-Id': finalOperatorId } }
      );
      setDocToVerify(null);
      // A2: el nonce del reclamo acompaña al documento hasta la firma (vincula el vector biométrico)
      setSelectedDocument({ ...data.document, signNonce: data.signNonce });
      setCurrentView('editor');
    } catch (err: unknown) {
      console.error('[App] Error al reclamar documento:', err);
      const msg = axios.isAxiosError(err) && err.response?.data?.error 
        ? err.response.data.error 
        : 'Error al intentar abrir el documento. Es posible que ya no esté disponible.';
      notify.error(msg);
      setDocToVerify(null);
    }
  }, [isAdmin, loggedOperatorId]);

  const handleCloseEditor = useCallback(() => {
    setSelectedDocument(null);
    setCurrentView('list');
  }, []);

  const [showSuperAdminLogin, setShowSuperAdminLogin] = useState(false);

  // H-1: PIN inicial o restablecido por IT pendiente de cambio (lo marca el login o un 403 del servidor)
  const [secretChangePending, setSecretChangePending] = useState(isSecretChangePending);
  useEffect(() => {
    const sync = () => setSecretChangePending(isSecretChangePending());
    window.addEventListener(MUST_CHANGE_SECRET_EVENT, sync);
    return () => window.removeEventListener(MUST_CHANGE_SECRET_EVENT, sync);
  }, []);

  // ── Render condicional para Login Global ──
  if (loggedOperatorRole === ROLES.SUPERADMIN) {
    // Si está impersonando, tenantId no estará vacío (se seteará desde el dashboard global)
    if (tenantId) {
      // Flujo normal impersonando, pero el token ya está en localStorage.
      // Se renderizará AppLayout más abajo.
    } else {
      return <SuperAdminLayout />;
    }
  }

  if (!tenantId) {
    if (showSuperAdminLogin) {
      return (
        <SuperAdminLogin 
          onBack={() => setShowSuperAdminLogin(false)} 
          onLogin={(id, role, name) => handleGlobalLogin(id, role, name)}
        />
      );
    }
    return <DepartmentLogin onGlobalAccess={() => setShowSuperAdminLogin(true)} />;
  }

  if (!loggedOperatorId || !loggedOperatorRole) {
    return (
      <div className="relative min-h-screen">
        <ProfessionalLogin onLogin={(id, role, name) => {
          handleGlobalLogin(id, role, name);
        }} />
      </div>
    );
  }

  if (secretChangePending && loggedOperatorRole !== ROLES.SUPERADMIN) {
    return (
      <ForcedSecretChange
        kind="pin"
        title="Cambie su PIN"
        subtitle={`${loggedOperatorName ?? 'Su PIN'}: el PIN actual lo asignó IT. Elija uno nuevo que solo usted conozca para continuar.`}
        rule={PIN_RULE_MESSAGE}
        validate={(pin) => (isValidPin(pin) ? null : PIN_RULE_MESSAGE)}
        onSubmit={async (currentPin, newPin) => {
          const { data } = await api.post<{ token: string }>('/api/users/me/pin', { currentPin, newPin });
          // El cambio cierra las sesiones anteriores: se sigue con el token nuevo
          localStorage.setItem('auth_token', data.token);
          clearSecretChangePending();
        }}
        onCancel={() => handleLogout()}
      />
    );
  }

  const renderAdminView = () => {
    switch (currentView) {
      case 'template-builder':
        return <TemplateBuilder onBack={() => setCurrentView('list')} />;
      case 'signed':
        return <SignedDocumentsList onBack={() => setCurrentView('list')} />;
      case 'settings':
        return <SettingsView onBack={() => setCurrentView('list')} onLogout={() => handleLogout({ clearDepartment: true })} />;
      case 'audit':
        return <AuditLogList onBack={() => setCurrentView('list')} />;
      case 'editor':
        return selectedDocument ? <DocumentEditor document={selectedDocument} onClose={handleCloseEditor} /> : null;
      case 'list':
      default:
        return (
          <div className="flex flex-col h-full relative">
            <FilterPanel documents={allDocuments} activeFilter={activeFilter} onFilterChange={setActiveFilter} />

            <div className="flex-1 overflow-hidden bg-surface-soft dark:bg-surface-dark">
              <DocumentList
                {...documentListProps}
                activeFilter={activeFilter}
                onSelectDocument={handleSelectDocument}
              />
            </div>

            <div className="absolute bottom-4 right-4 flex flex-col gap-2 z-10 opacity-30 hover:opacity-100 transition-all">
              <button
                onClick={() => setCurrentView('signed')}
                className="w-10 h-10 bg-white dark:bg-surface-dark-elevated rounded-full border border-hairline dark:border-hairline/30 flex items-center justify-center text-text-neutral hover:text-green-500 hover:border-green-500 transition-colors"
                title="Documentos Firmados"
              >
                <FolderCheck size={18} />
              </button>
              <button
                onClick={() => setCurrentView('template-builder')}
                className="w-10 h-10 bg-white dark:bg-surface-dark-elevated rounded-full border border-hairline dark:border-hairline/30 flex items-center justify-center text-text-neutral hover:text-brand-500 hover:border-blue-500 transition-colors"
                title="Administración de Plantillas"
              >
                <LayoutTemplate size={18} />
              </button>
              <button
                onClick={() => setCurrentView('audit')}
                className="w-10 h-10 bg-white dark:bg-surface-dark-elevated rounded-full border border-hairline dark:border-hairline/30 flex items-center justify-center text-text-neutral hover:text-orange-500 hover:border-orange-500 transition-colors"
                title="Registro de Operaciones"
              >
                <ClipboardList size={18} />
              </button>
              <button
                onClick={() => setCurrentView('settings')}
                className="w-10 h-10 bg-white dark:bg-surface-dark-elevated rounded-full border border-hairline dark:border-hairline/30 flex items-center justify-center text-text-neutral hover:text-purple-500 hover:border-purple-500 transition-colors"
                title="Configuración"
              >
                <Settings size={18} />
              </button>
            </div>
          </div>
        );
    }
  };

  const renderKioskView = () => {
    switch (currentView) {
      case 'editor':
        return selectedDocument ? <DocumentEditor document={selectedDocument} onClose={handleCloseEditor} /> : null;
      case 'list':
      default:
        // En modo kiosko ocultamos el FilterPanel y forzamos ancho/alto máximo
        return (
          <div className="flex-1 h-full overflow-hidden bg-white">
            <DocumentList
              {...documentListProps}
              activeFilter={null}
              onSelectDocument={handleSelectDocument}
            />
            {docToVerify && (
              <PinVerification 
                title="Identificación"
                subtitle="El documento requiere autenticación para ser reclamado"
                onSuccess={(operatorId) => handleSelectDocument(docToVerify, operatorId)}
                onCancel={() => setDocToVerify(null)}
              />
            )}
          </div>
        );
    }
  };

  if (isAdmin) {
    return (
      <AppLayout socketConnected={socketConnected} onLogout={() => handleLogout({ clearDepartment: true })} onRefresh={handleRefresh} operatorName={loggedOperatorName}>
        {renderAdminView()}
      </AppLayout>
    );
  } else {
    return (
      <KioskLayout 
        onLogout={loggedOperatorId ? () => handleLogout() : undefined} 
        onRefresh={handleRefresh} 
        operatorName={loggedOperatorName}
        onAdminUnlock={undefined}
      >
        {renderKioskView()}
      </KioskLayout>
    );
  }
}