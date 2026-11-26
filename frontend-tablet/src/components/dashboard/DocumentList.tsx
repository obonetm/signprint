import { useState } from 'react';
import api, { API_BASE } from '../../lib/api';
import { FileText, AlertCircle, Loader2 } from 'lucide-react';
import type { Document } from '../../types/index';
import type { DocumentsLoadState } from '../../hooks/useDocuments';
import { FallbackModal } from './FallbackModal';

import { DocumentCard } from './DocumentCard';
import { notify } from '../../lib/notify';




// ── Main component ─────────────────────────────────────────────────────────

interface DocumentListProps {
 /** Documentos de la bandeja (fuente única: useDocuments, ya filtrados por grupo de quiosco) */
 documents: Document[];
 loadState: DocumentsLoadState;
 errorMessage: string;
 /** Ids recién llegados por socket (animación de entrada) */
 newIds: Set<string>;
 /** Filtro activo por PC de origen (null = mostrar todos) */
 activeFilter: string | null;
 /** Callback cuando el usuario hace clic en un documento PENDING */
 onSelectDocument: (id: string, operatorId?: string) => void;
 /** Recarga la bandeja */
 onRefresh: () => void;
 /** Quita un documento de la bandeja sin recargar */
 onRemoved: (id: string) => void;
}

/**
 * DocumentList — Bandeja de entrada de documentos en tiempo real.
 * Solo presenta: la carga y los eventos de socket viven en useDocuments (L1: un único origen de datos).
 */
export function DocumentList({ documents, loadState, errorMessage, newIds, activeFilter, onSelectDocument, onRefresh, onRemoved }: DocumentListProps) {
 // Estado para el modal de Fallback
 const [selectedOrphanDoc, setSelectedOrphanDoc] = useState<Document | null>(null);

 // ── Filtrado derivado ──────────────────────────────────────────────
 const visibleItems = activeFilter
 ? documents.filter((d) => d.originPc === activeFilter)
 : documents;

 // ── Render: loading ────────────────────────────────────────────────
 if (loadState === 'loading' || (loadState === 'idle' && documents.length === 0)) {
 return (
 <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-[24px] p-6 overflow-y-auto h-full content-start">
 {Array.from({ length: 8 }).map((_, i) => (
 <div
 key={i}
 className="h-[120px] rounded-[12px] bg-[var(--surface-card)] border border-[var(--surface-border)] animate-pulse"
 style={{ animationDelay: `${i * 80}ms` }}
 />
 ))}
 </div>
 );
 }

 // ── Render: error ──────────────────────────────────────────────────
 if (loadState === 'error') {
 return (
 <div className="flex flex-col items-center justify-center h-full gap-3 p-8 text-center">
 <div className="w-14 h-14 rounded-xl bg-red-50 dark:bg-red-900/20 flex items-center justify-center">
 <AlertCircle size={24} className="text-red-400"/>
 </div>
 <p className="text-sm font-semibold text-text-primary dark:text-white">
 Error al cargar documentos
 </p>
 <p className="text-xs text-text-secondary dark:text-text-neutral max-w-xs">
 {errorMessage}
 </p>
 <button
 onClick={onRefresh}
 className="mt-2 px-4 py-1.5 text-xs font-medium rounded-lg bg-brand-500 text-white hover:bg-brand-600 transition-colors"
 >
 Reintentar
 </button>
 </div>
 );
 }

 // ── Render: lista vacía ────────────────────────────────────────────
 if (visibleItems.length === 0) {
 return (
 <div className="flex flex-col items-center justify-center h-full gap-3 p-8 text-center">
 <div className="w-14 h-14 rounded-xl bg-surface-strong dark:bg-surface-dark-elevated flex items-center justify-center">
 <FileText size={24} className="text-text-neutral dark:text-text-secondary"/>
 </div>
 <p className="text-sm font-semibold text-text-primary dark:text-white">
 Sin documentos pendientes
 </p>
 <p className="text-xs text-text-neutral dark:text-text-secondary max-w-xs leading-relaxed">
 {activeFilter
 ? `No hay documentos de"${activeFilter}"en este momento.`
 : 'Cuando un PC clínico envíe un PDF, aparecerá aquí en tiempo real.'}
 </p>
 <div className="flex items-center gap-1.5 mt-1 text-xs text-text-neutral dark:text-text-secondary">
 <Loader2 size={11} className="animate-spin"/>
 <span>Escuchando eventos...</span>
 </div>
 </div>
 );
 }

 // ── Handlers Fase 2 & Eliminación ──────────────────────────────────
 const handleDeleteDocument = async (e: React.MouseEvent, docId: string) => {
 e.stopPropagation();
 if (!window.confirm('¿Estás seguro de que deseas eliminar este documento?')) return;
 try {
 await api.delete(`${API_BASE}/api/documents/${docId}`);
 onRemoved(docId);
 } catch (err) {
 console.error('[DocumentList] Error al eliminar documento:', err);
 notify.error('Error al eliminar el documento.');
 }
 };



 // ── Render: lista de documentos ────────────────────────────────────
 return (
 <>
 <div
 id="document-list"
 className="flex flex-col p-6 overflow-y-auto h-full gap-3 content-start max-w-4xl mx-auto w-full"
 aria-label="Lista de documentos"
 >
 {visibleItems.map((doc) => {
 return (
 <DocumentCard
 key={`doc-${doc.id}`}
 doc={doc}
 isNew={newIds.has(doc.id)}
 onDelete={handleDeleteDocument}
 onClick={() => {
 if (!doc.templateId) {
 setSelectedOrphanDoc(doc);
 } else {
 onSelectDocument(doc.id);
 }
 }}
 />
 );
 })}
 </div>

 {/* Modal de contingencia (Fallback) */}
 {selectedOrphanDoc && (
 <FallbackModal
 document={selectedOrphanDoc}
 onClose={() => setSelectedOrphanDoc(null)}
 onSuccess={() => {
 setSelectedOrphanDoc(null);
 onRefresh();
 }}
 />
 )}


 </>
 );
}
