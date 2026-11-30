import { useState, useCallback, useEffect, Suspense } from 'react';
import { prefetchPublicKey } from './lib/crypto';
import api from './lib/api';
import { AppLayout } from './components/layout/AppLayout';
import { KioskLayout } from './components/layout/KioskLayout';
import { DocumentList } from './components/dashboard/DocumentList';
import { FilterPanel } from './components/dashboard/FilterPanel';
import { DocumentEditor } from './features/signatures/components/DocumentEditor';
import { DocumentPreview } from './features/documents/components/DocumentPreview';
import { ProfessionalLogin } from './components/auth/ProfessionalLogin';
import { DepartmentLogin } from './components/auth/DepartmentLogin';
import { SuperAdminLogin } from './components/auth/SuperAdminLogin';
import { FirstRunSetup } from './components/auth/FirstRunSetup';
import { useTenant } from './contexts/TenantContext';
import { LayoutTemplate, FolderCheck, Settings, ClipboardList } from 'lucide-react';
import type { Document } from './types/index';
import { PinVerification } from './components/auth/PinVerification';
import { ForcedSecretChange } from './components/auth/ForcedSecretChange';
import { clearSecretChangePending, isSecretChangePending, MUST_CHANGE_SECRET_EVENT } from './lib/secret-change';
import { isValidPin, PIN_RULE_MESSAGE } from './lib/pin';

// Hooks
import { useSession } from './contexts/AuthContext';
import { lazyView, ViewLoading } from './lib/lazy-view';
import { useClaimDocument } from './features/documents/hooks/useClaimDocument';
import { useSocket } from './hooks/useSocket';
import { useDocuments } from './features/documents/hooks/useDocuments';
import { ROLES } from './types';
import type { SettingsTab } from './pages/it/Settings';
import { sessionStore } from './lib/session';

// Fase 10c: las pantallas de IT se descargan al abrirlas (el editor de firma, no: ha de ir sin red)
const TemplateBuilder = lazyView(() => import('./pages/it/TemplateBuilder').then(m => m.TemplateBuilder));
const SignedDocumentsList = lazyView(() => import('./pages/it/SignedDocumentsList').then(m => m.SignedDocumentsList));
const SettingsView = lazyView(() => import('./pages/it/Settings').then(m => m.Settings));
const SuperAdminLayout = lazyView(() => import('./components/superadmin/SuperAdminLayout').then(m => m.SuperAdminLayout));

type AppView = 'list' | 'editor' | 'preview' | 'template-builder' | 'signed' | 'settings' | 'it-command-center';


export default function App() {
  const { tenantId } = useTenant();


  const {
    loggedOperatorId,
    loggedOperatorRole,
    loggedOperatorName,
    isAdmin,
    handleGlobalLogin,
    handleLogout
  } = useSession();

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
  // DUP-12: el registro antiguo de operaciones se retiró; el botón abre la auditoría real de Configuración
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general');
  const openSettings = (tab: SettingsTab) => { setSettingsTab(tab); setCurrentView('settings'); };
  const [selectedDocument, setSelectedDocument] = useState<Document | null>(null);
  const openEditor = useCallback((doc: Document) => {
    setSelectedDocument(doc);
    setCurrentView('editor');
  }, []);
  const { docToVerify, setDocToVerify, selectDocument: handleSelectDocument } = useClaimDocument(openEditor);
  // D3 (ADR-0009): IT no reclama documentos para firma; los abre en una vista previa de solo lectura
  const handlePreviewDocument = useCallback((id: string) => {
    const doc = allDocuments.find(d => d.id === id);
    if (!doc) return;
    setSelectedDocument(doc);
    setCurrentView('preview');
  }, [allDocuments]);

  const handleCloseEditor = useCallback(() => {
    setSelectedDocument(null);
    setCurrentView('list');
  }, []);

  const [showSuperAdminLogin, setShowSuperAdminLogin] = useState(false);
  // T-09.1: configuración inicial en /setup (solo disponible mientras no hay SuperAdmin)
  const [showFirstRunSetup, setShowFirstRunSetup] = useState(() => window.location.pathname.replace(/\/+$/, '') === '/setup');

  // H-1: PIN inicial o restablecido por IT pendiente de cambio (lo marca el login o un 403 del servidor)
  const [secretChangePending, setSecretChangePending] = useState(isSecretChangePending);
  useEffect(() => {
    const sync = () => setSecretChangePending(isSecretChangePending());
    window.addEventListener(MUST_CHANGE_SECRET_EVENT, sync);
    return () => window.removeEventListener(MUST_CHANGE_SECRET_EVENT, sync);
  }, []);

  // ── Render condicional para Login Global ──
  if (loggedOperatorRole === ROLES.SUPERADMIN) {
    // Sin departamento: panel global. Impersonando (con tenantId) se sigue al AppLayout de más abajo
    if (!tenantId) return <Suspense fallback={<ViewLoading />}><SuperAdminLayout onLogout={() => void handleLogout()} loggedOperatorName={loggedOperatorName} /></Suspense>;
  }

  if (!tenantId) {
    if (showFirstRunSetup) {
      return (
        <FirstRunSetup
          onDone={() => {
            window.history.replaceState(null, '', '/');
            setShowFirstRunSetup(false);
            setShowSuperAdminLogin(true);
          }}
        />
      );
    }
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
          sessionStore.set('auth_token', data.token);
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
        return <SettingsView initialTab={settingsTab} onBack={() => setCurrentView('list')} onLogout={() => handleLogout({ clearDepartment: true })} />;
      case 'preview':
        return selectedDocument ? <DocumentPreview document={selectedDocument} onClose={handleCloseEditor} /> : null;
      case 'list':
      default:
        return (
          <div className="flex flex-col h-full relative">
            <FilterPanel documents={allDocuments} activeFilter={activeFilter} onFilterChange={setActiveFilter} />

            <div className="flex-1 overflow-hidden bg-surface-soft">
              <DocumentList
                {...documentListProps}
                activeFilter={activeFilter}
                onSelectDocument={handlePreviewDocument}
              />
            </div>

            <div className="absolute bottom-4 right-4 flex flex-col gap-2 z-10 opacity-30 hover:opacity-100 transition-all">
              <button
                onClick={() => setCurrentView('signed')}
                className="w-10 h-10 bg-white rounded-full border border-hairline flex items-center justify-center text-text-neutral hover:text-green-500 hover:border-green-500 transition-colors"
                title="Documentos Firmados"
              >
                <FolderCheck size={18} />
              </button>
              <button
                onClick={() => setCurrentView('template-builder')}
                className="w-10 h-10 bg-white rounded-full border border-hairline flex items-center justify-center text-text-neutral hover:text-brand-500 hover:border-blue-500 transition-colors"
                title="Administración de Plantillas"
              >
                <LayoutTemplate size={18} />
              </button>
              {loggedOperatorRole === ROLES.SUPERADMIN && (
                <button
                  onClick={() => openSettings('audit')}
                  className="w-10 h-10 bg-white rounded-full border border-hairline flex items-center justify-center text-text-neutral hover:text-orange-500 hover:border-orange-500 transition-colors"
                  title="Registro de auditoría"
                >
                  <ClipboardList size={18} />
                </button>
              )}
              <button
                onClick={() => openSettings('general')}
                className="w-10 h-10 bg-white rounded-full border border-hairline flex items-center justify-center text-text-neutral hover:text-purple-500 hover:border-purple-500 transition-colors"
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
        <Suspense fallback={<ViewLoading />}>{renderAdminView()}</Suspense>
      </AppLayout>
    );
  } else {
    return (
      <KioskLayout 
        onLogout={loggedOperatorId ? () => handleLogout() : undefined} 
        onRefresh={handleRefresh} 
        operatorName={loggedOperatorName}
      >
        {renderKioskView()}
      </KioskLayout>
    );
  }
}