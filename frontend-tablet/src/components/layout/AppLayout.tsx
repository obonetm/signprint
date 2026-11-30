import { type ReactNode } from 'react';
import { useGlobalSettings } from '../../hooks/useGlobalSettings';
import { Wifi, WifiOff, Activity, LogOut, RefreshCw, CloudOff, RefreshCcw } from 'lucide-react';

import { useNetworkSync } from '../../hooks/useNetworkSync';
import { ROLES } from '../../types';
import { TestCertificateBanner } from './TestCertificateBanner';
import { TsaBanner } from './TsaBanner';
import { ServerCertificatesBanner } from './ServerCertificatesBanner';
import { SyncConflictBanner } from './SyncConflictBanner';
import { sessionStore } from '../../lib/session';
import { PRODUCT_NAME } from '../../lib/brand';

interface AppLayoutProps {
  children: ReactNode;
  socketConnected: boolean;
  onLogout?: () => void;
  onRefresh?: () => void;
  operatorName?: string | null;
}

/**
 * AppLayout — Estructura principal full-screen para la tableta.
 *
 * Responsabilidades:
 * - Contiene el header con branding, indicador de conexión WS y toggle de tema.
 * - Gestiona el estado dark/light mode añadiendo/quitando la clase .dark en <html>.
 * - Renderiza el área de contenido principal que ocupa el espacio restante sin overflow.
 */
export function AppLayout({ children, socketConnected, onLogout, onRefresh, operatorName }: AppLayoutProps) {
  const centerName = useGlobalSettings()?.global_center_name ?? '';
  
  const { isOnline, pendingCount, isSyncing, conflicts, dismissConflicts } = useNetworkSync();

  return (
    <div
      className="flex flex-col h-full w-full bg-surface-bg text-text-primary"
    >
      {sessionStore.get('current_operator_role') === ROLES.SUPERADMIN && (
        <div className="bg-purple-600 text-white text-xs font-bold text-center py-1 flex items-center justify-center gap-2">
          <span>⚠️ Estás actuando bajo suplantación (Impersonation) en este departamento. Las acciones se auditarán a tu nombre.</span>
          <button 
            onClick={() => {
              sessionStore.remove('current_tenant_id');
              window.location.reload();
            }}
            className="underline hover:text-purple-200"
          >
            Salir
          </button>
        </div>
      )}
      
      {/* ── Cabecera clara ─────────────────────────── */}
      <header
        className="flex items-center justify-between px-4 sm:px-6 h-16 shrink-0 border-b border-hairline bg-surface-card sticky top-0 z-50"
      >
        {/* Branding */}
        <div className="flex items-center gap-3">
          <div className="flex items-center justify-center w-8 h-8 rounded-xl bg-brand-500">
            <Activity size={16} className="text-white" />
          </div>
          <div className="hidden sm:flex flex-col justify-center">
            <h1 className="text-base font-display font-normal leading-none flex items-center gap-2 tracking-tight text-text-primary">
              {PRODUCT_NAME}
              {centerName && (
                <>
                  <span className="text-text-muted font-normal">|</span>
                  <span className="text-brand-500 font-medium">{centerName}</span>
                </>
              )}
            </h1>
          </div>
        </div>

        {/* Right controls */}
        <div className="flex items-center gap-2 sm:gap-3">
          {/* Logged in Operator */}
          {operatorName && (
            <div className="hidden sm:flex items-center">
              <span className="text-xs font-semibold text-text-secondary bg-surface-strong border border-hairline rounded-full px-3 py-1.5">
                {operatorName}
              </span>
            </div>
          )}

          {/* WebSocket connection indicator */}
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface-strong border border-hairline">
            {socketConnected ? (
              <>
                <Wifi size={14} className="text-status-success" />
                <span className="text-xs font-semibold text-status-success hidden sm:inline">En línea</span>
              </>
            ) : (
              <>
                <WifiOff size={14} className="text-status-error" />
                <span className="text-xs font-semibold text-status-error hidden sm:inline">Sin conexión</span>
              </>
            )}
            {/* Status dot */}
            <span
              className={`w-2 h-2 rounded-full ml-1 sm:ml-2 ${
                socketConnected
                  ? 'bg-status-success animate-pulse'
                  : 'bg-status-error'
              }`}
            />
          </div>

          <div className="w-px h-5 bg-hairline mx-1 hidden sm:block"></div>

          {onRefresh && (
            <button
              onClick={onRefresh}
              className="flex items-center gap-2 px-3 py-1.5 rounded-full text-brand-500 bg-surface-strong hover:bg-hairline-soft transition-colors border border-hairline"
              title="Refrescar vista"
            >
              <RefreshCw size={16} />
              <span className="text-xs font-semibold hidden sm:inline">Refrescar</span>
            </button>
          )}


          {/* Logout button */}
          {onLogout && (
            <button
              onClick={onLogout}
              className="flex items-center justify-center w-9 h-9 rounded-full transition-colors hover:bg-status-error/10 text-text-neutral hover:text-status-error border border-transparent hover:border-status-error/20"
              title="Cerrar sesión"
            >
              <LogOut size={18} />
            </button>
          )}
        </div>
      </header>

      {/* SEC-9: sellado con el certificado de pruebas del motor */}
      <TestCertificateBanner />
      {/* ADR-0017: sin TSA configurada o con documentos aún sin sello de tiempo */}
      <TsaBanner />
      {/* T-06.5: certificados del servidor (TLS y CA de agentes) por caducar, caducados o autofirmados */}
      <ServerCertificatesBanner />
      {/* ROB-7: firmas offline rechazadas al enviarlas */}
      <SyncConflictBanner conflicts={conflicts} onDismiss={dismissConflicts} />

      {/* ── Offline & Sync Banners ───────────────────────────────────────── */}
      {!isOnline && (
        <div className="bg-orange-500 text-white px-4 py-2 flex items-center justify-center gap-2 text-sm font-medium z-40">
          <CloudOff size={16} />
          Modo sin conexión. Los cambios se guardarán localmente.
        </div>
      )}
      
      {isOnline && (pendingCount > 0 || isSyncing) && (
        <div className="bg-brand-500 text-white px-4 py-2 flex items-center justify-center gap-2 text-sm font-medium z-40">
          <RefreshCcw size={16} className={isSyncing ? 'animate-spin' : ''} />
          {isSyncing 
            ? `Sincronizando ${pendingCount} firmas pendientes...` 
            : `Sincronización pendiente (${pendingCount})`}
        </div>
      )}

      {/* ── Main content area ──────────────────────────────────────────── */}
      <main className="flex-1 overflow-hidden">
        {children}
      </main>
    </div>
  );
}
