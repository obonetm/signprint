import { type ReactNode, useState } from 'react';
import { Activity, LogOut, RefreshCw, CloudOff, RefreshCcw, FileX2 } from 'lucide-react';
import { RevocationDialog } from '../../features/documents/components/RevocationDialog';
import { useTenant } from '../../contexts/TenantContext';
import { useNetworkSync } from '../../hooks/useNetworkSync';
import { SyncConflictBanner } from './SyncConflictBanner';
import { PRODUCT_NAME } from '../../lib/brand';

interface KioskLayoutProps {
 children: ReactNode;
 onLogout?: () => void;
 onRefresh?: () => void;
 operatorName?: string | null;
}

/**
 * KioskLayout — Estructura ultra-minimalista para operadores clínicos (doctores, enfermeros).
 *
 * Responsabilidades:
 * - Evitar distracciones visuales o menús de navegación complejos.
 * - Forzar un diseño"Paciente-Céntrico", limpio y muy claro.
 * - Cabecera enfocada únicamente en identificar la clínica, el doctor y permitir el cierre seguro de sesión.
 */
export function KioskLayout({ children, onLogout, onRefresh, operatorName }: KioskLayoutProps) {
 const { tenantName } = useTenant();
 const centerName = tenantName || '';
 const { isOnline, pendingCount, isSyncing, conflicts, dismissConflicts } = useNetworkSync();
 // B5: revocación de un consentimiento a partir del CSV de la copia del paciente
 const [revocationOpen, setRevocationOpen] = useState(false);

 return (
 <div className="flex flex-col h-full w-full bg-white text-ink">
 {/* ── Header Minimalista ────────────────────────────────────────── */}
 <header className="flex items-center justify-between px-6 h-[72px] shrink-0 border-b border-hairline bg-surface-soft z-50">
 
 {/* Branding Clínico */}
 <div className="flex items-center gap-4">
 <div className="flex items-center justify-center w-10 h-10 rounded-lg bg-brand-600">
 <Activity size={24} className="text-white"/>
 </div>
 <div className="flex flex-col justify-center">
 <h1 className="text-xl font-display font-bold leading-tight text-text-primary flex items-center gap-2 tracking-tight">
 {PRODUCT_NAME}
 </h1>
 {centerName && (
 <span className="text-sm text-brand-600 font-medium">
 {centerName}
 </span>
 )}
 </div>
 </div>

 {/* Zona de Operador y Salida */}
 <div className="flex items-center gap-6">
 
 {/* Identificación del Profesional (Muy visible) */}
 {operatorName && (
 <div className="flex items-center gap-2">
 <span className="text-sm font-medium text-text-secondary">Profesional:</span>
 <span className="text-base font-bold text-text-primary bg-white border border-hairline rounded-lg px-4 py-2">
 Dr/a. {operatorName}
 </span>
 </div>
 )}

 {/* B5: revocar un consentimiento firmado */}
 {operatorName && (
 <button
 id="btn-open-revocation"
 onClick={() => setRevocationOpen(true)}
 className="flex items-center gap-2 px-4 py-2 rounded-lg text-amber-700 bg-white hover:bg-amber-50 transition-all border border-amber-300 font-semibold"
 title="El paciente retira un consentimiento ya firmado: se genera un documento de revocación para que lo firme"
 >
 <FileX2 size={20} />
 <span>Revocar consentimiento</span>
 </button>
 )}

 {/* Botón Refrescar */}
 {onRefresh && (
 <button
 onClick={onRefresh}
 className="flex items-center gap-2 px-4 py-2 rounded-lg text-text-secondary bg-white hover:bg-surface-strong hover:text-ink transition-all border border-hairline font-semibold"
 title="Refrescar lista"
 >
 <RefreshCw size={20} />
 <span>Actualizar</span>
 </button>
 )}

 {/* Botón de Salida Gigante para seguridad del Kiosko */}
 <button
 onClick={onLogout}
 className="flex items-center gap-2 px-5 py-2.5 rounded-lg text-white bg-red-600 hover:bg-red-700 transition-all font-bold text-lg"
 title="Cerrar sesión de forma segura"
 >
 <LogOut size={22} />
 <span>Cerrar Sesión</span>
 </button>
 
 </div>
 </header>

 {/* ROB-7: firmas offline rechazadas al enviarlas */}
 <SyncConflictBanner conflicts={conflicts} onDismiss={dismissConflicts} />
 {/* ── Offline & Sync Banners ───────────────────────────────────────── */}
 {!isOnline && (
  <div className="bg-orange-500 text-white px-4 py-2 flex items-center justify-center gap-2 text-sm font-medium z-40">
  <CloudOff size={16} />
  Modo sin conexión. Los firmas se guardarán en la tableta.
  </div>
 )}
 
 {isOnline && (pendingCount > 0 || isSyncing) && (
  <div className="bg-brand-600 text-white px-4 py-2 flex items-center justify-center gap-2 text-sm font-medium z-40">
  <RefreshCcw size={16} className={isSyncing ? 'animate-spin' : ''} />
  {isSyncing 
  ? `Sincronizando ${pendingCount} firmas pendientes...` 
  : `Sincronización pendiente (${pendingCount})`}
  </div>
 )}

 {/* ── Main content area ──────────────────────────────────────────── */}
 <main className="flex-1 overflow-hidden bg-white">
 {children}
 </main>
 {revocationOpen && <RevocationDialog onClose={() => setRevocationOpen(false)} onCreated={onRefresh}/>}
 </div>
 );
}
