import { FileText, Lock, Clock, X, Hourglass } from 'lucide-react';
import { describeExpiry, useMinuteClock } from '../../lib/expiration';
import type { Document } from '../../types/index';
import { DOCUMENT_STATUS } from '../../types';

/**
 * Convierte una fecha ISO a texto relativo legible.
 * Ejemplos:"hace 2 min","hace 1 h","hace 3 días"
 */
function timeAgo(isoDate: string): string {
 const diff = Date.now() - new Date(isoDate).getTime();
 const mins = Math.floor(diff / 60_000);
 const hours = Math.floor(diff / 3_600_000);
 const days = Math.floor(diff / 86_400_000);

 if (mins < 1) return 'Ahora mismo';
 if (mins < 60) return `hace ${mins} min`;
 if (hours < 24) return `hace ${hours} h`;
 return `hace ${days} día${days !== 1 ? 's' : ''}`;
}

const STATUS_LABELS: Record<Document['status'], string> = {
 PENDING: 'Pendiente',
 PROCESSING: 'En proceso',
 COMPLETED: 'Completado',
 CANCELLED: 'Cancelado',
 MARKING_FOR_DELETION: 'Caducando',
 EXPIRED: 'Caducado',
 PENDING_TIMESTAMP: 'Firmado, pendiente de sello',
 SEAL_ERROR: 'Error de sellado',
};

export interface DocumentCardProps {
 doc: Document;
 isNew: boolean; // true → animar entrada
 onClick: () => void;
 onDelete?: (e: React.MouseEvent, docId: string) => void;
}

export function DocumentCard({ doc, isNew, onClick, onDelete }: DocumentCardProps) {
 const isLocked = doc.status === DOCUMENT_STATUS.PROCESSING;
 const isCompleted = doc.status === DOCUMENT_STATUS.COMPLETED;
 const isDisabled = isLocked || isCompleted;
 // B6: aviso antes de que caduque un documento pendiente
 const now = useMinuteClock();
 const expiry = doc.status === DOCUMENT_STATUS.PENDING ? describeExpiry(doc, now) : null;

 return (
 <article
 id={`doc-card-${doc.id}`}
 aria-label={`Documento ${doc.filename} — ${STATUS_LABELS[doc.status]}`}
 aria-disabled={isDisabled}
 onClick={() => {
 // Evitar que el click seleccione si se clicó directamente en el checkbox
 if (isDisabled) return;
 onClick();
 }}
 className={[
 // Layout (Responsivo)
 'relative flex flex-col p-[16px] rounded-[12px] border',
 'transition-all duration-200 ease-out',
 // Animación de entrada para documentos nuevos
 isNew ? 'animate-[slideIn_0.35s_ease-out_both]' : '',
 // Interactividad según estado
 isDisabled
 ? 'opacity-45 cursor-not-allowed select-none bg-[var(--surface-bg)]'
 : [
 'cursor-pointer',
 'hover:bg-surface-bg',
 'bg-surface-card',
 ].join(' '),
 // Colores base
 'border-surface-border shadow-none',
 // Highlight borde izquierdo según estado
 !isLocked && !isCompleted
 ? 'border-l-4 border-l-status-warning'
 : isLocked
 ? 'border-l-4 border-l-brand-500'
 : 'border-l-4 border-l-status-success',
 ].join(' ')}
 >
 {/* Contenedor principal horizontal */}
 <div className="flex items-center gap-4 w-full relative">
 {/* Botón Eliminar (X) para PENDING */}
 {doc.status === DOCUMENT_STATUS.PENDING && onDelete && (
 <button
 onClick={(e) => onDelete(e, doc.id)}
 className="absolute -top-1 -right-1 p-1 text-text-neutral hover:text-red-500 hover:bg-red-50 rounded-full transition-colors z-10"
 title="Eliminar documento"
 aria-label="Eliminar documento"
 >
 <X size={14} />
 </button>
 )}

 {/* ── Icono del documento ─────────────────────────────────── */}
 <div
 className={[
 'flex-shrink-0 flex items-center justify-center w-10 h-10 rounded-md',
 isLocked
 ? 'bg-status-warning/10'
 : 'bg-brand-500/10',
 ].join(' ')}
 >
 {isLocked ? (
 <Lock size={18} className="text-status-warning"/>
 ) : (
 <FileText size={18} className="text-brand-500"/>
 )}
 </div>

 {/* ── Info principal (Nombre y PC) ────────────────────────── */}
 <div className="flex-1 min-w-0 flex flex-col justify-center">
 <p className="text-[15px] font-display font-bold leading-snug truncate text-text-primary">
 {doc.filename}
 </p>
 <div className="flex items-center gap-3 mt-1">
 <p className="text-[13px] font-medium text-text-secondary truncate flex items-center gap-1.5">
 <span className="w-1.5 h-1.5 rounded-full bg-text-neutral"></span>
 {doc.originPc}
 </p>
 {expiry?.warning && (
 <p
 data-expiry-warning
 title={`Caduca a las ${expiry.expiresAt.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}: firme antes o se borrará`}
 className={`text-xs font-semibold inline-flex items-center px-1.5 py-0.5 rounded-md ${expiry.remainingMs < 30 * 60_000 ? 'text-red-700 bg-red-50' : 'text-amber-700 bg-amber-50'}`}
 >
 <Hourglass size={10} className="mr-1"/>
 {expiry.label}
 </p>
 )}
 {isLocked && doc.lockedByTabletId && (
 <p className="text-xs text-status-warning font-semibold bg-status-warning/10 inline-flex items-center px-1.5 py-0.5 rounded-md">
 <Lock size={10} className="mr-1"/>
 Bloqueado por {doc.lockedByTabletId}
 </p>
 )}
 </div>
 </div>

 {/* ── Metadatos (Tiempo y Estado) ─────────────────────────── */}
 <div className="flex items-center gap-4 flex-shrink-0 ml-4 pr-6">
 <div className="flex items-center gap-1.5 text-[12px] font-medium text-text-neutral min-w-[100px] justify-end">
 <Clock size={12} />
 <span>{timeAgo(doc.createdAt)}</span>
 </div>

 <span
 className={[
 'text-[12px] font-medium px-[12px] py-[4px] rounded-full text-center min-w-[100px]',
 doc.status === DOCUMENT_STATUS.PENDING
 ? 'bg-status-warning/10 text-status-warning'
 : doc.status === DOCUMENT_STATUS.PROCESSING
 ? 'bg-brand-500/10 text-brand-500'
 : 'bg-status-success/10 text-status-success',
 ].join(' ')}
 >
 {STATUS_LABELS[doc.status]}
 </span>
 </div>
 </div>

 {/* Overlay de bloqueo (PROCESSING) */}
 {isLocked && (
 <div className="absolute inset-0 rounded-xl bg-surface-dark/5 pointer-events-none"/>
 )}
 </article>
 );
}
