import { useEffect, useState } from 'react';
import api, { API_BASE } from '../../lib/api';
import { FileQuestion, X, Loader2 } from 'lucide-react';
import type { Document } from '../../types/index';


interface Template {
 id: string;
 name: string;
}

interface FallbackModalProps {
 document: Document;
 onClose: () => void;
 onSuccess: (documentId: string) => void;
}

export function FallbackModal({ document, onClose, onSuccess }: FallbackModalProps) {
 const [templates, setTemplates] = useState<Template[]>([]);
 const [selectedTemplate, setSelectedTemplate] = useState<string>('');
 const [loading, setLoading] = useState(false);
 const [error, setError] = useState('');

 useEffect(() => {
 // Fetch available templates
 api.get<Template[]>(`${API_BASE}/api/templates`)
 .then(res => {
 setTemplates(res.data);
 if (res.data.length > 0) setSelectedTemplate(res.data[0].id);
 })
 .catch(err => {
 console.error('Error fetching templates', err);
 setError('No se pudieron cargar las plantillas.');
 });
 }, []);

 const handleAssign = async () => {
 if (!selectedTemplate) return;
 
 setLoading(true);
 setError('');

 try {
 await api.patch(`${API_BASE}/api/documents/${document.id}/template`, {
 templateId: selectedTemplate
 });
 // Navegamos al editor inmediatamente después
 onSuccess(document.id);
 } catch (err: unknown) {
 console.error('Error assigning template:', err);
 setError('Error al asignar la plantilla. Inténtalo de nuevo.');
 setLoading(false);
 }
 };

 return (
 <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-surface-dark/40 animate-[fadeIn_0.2s_ease-out]">
 <div className="bg-white dark:bg-surface-dark-elevated rounded-xl w-full max-w-md overflow-hidden animate-[slideUp_0.3s_ease-out]">
 
 {/* Header */}
 <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100 dark:border-hairline/30/70">
 <div className="flex items-center gap-3">
 <div className="p-2 bg-orange-50 dark:bg-orange-900/30 rounded-xl">
 <FileQuestion size={20} className="text-orange-500"/>
 </div>
 <h2 className="text-lg font-semibold text-ink dark:text-white">Documento no reconocido</h2>
 </div>
 <button 
 onClick={onClose}
 className="p-2 text-text-neutral hover:text-text-secondary dark:hover:text-gray-200 hover:bg-surface-soft dark:hover:bg-surface-dark rounded-full transition-colors"
 >
 <X size={20} />
 </button>
 </div>

 {/* Body */}
 <div className="p-6">
 <p className="text-sm text-text-secondary dark:text-text-muted mb-5 leading-relaxed">
 El sistema no ha podido identificar automáticamente el tipo de documento proveniente de <strong className="font-semibold">{document.originPc}</strong>. Por favor, selecciona la plantilla correcta:
 </p>

 <div className="space-y-2">
 <label className="text-xs font-medium text-text-secondary dark:text-text-neutral uppercase tracking-wider">
 Plantilla a aplicar
 </label>
 <select
 className="w-full bg-surface-soft dark:bg-surface-dark border border-hairline dark:border-hairline/30 text-ink dark:text-white text-sm rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-blue-500 block p-3 transition-colors"
 value={selectedTemplate}
 onChange={(e) => setSelectedTemplate(e.target.value)}
 disabled={loading || templates.length === 0}
 >
 {templates.length === 0 ? (
 <option value="">Cargando plantillas...</option>
 ) : (
 templates.map(t => (
 <option key={t.id} value={t.id}>{t.name}</option>
 ))
 )}
 </select>
 </div>

 {error && (
 <p className="text-sm text-red-500 mt-3">{error}</p>
 )}
 </div>

 {/* Footer */}
 <div className="px-6 py-4 bg-surface-soft dark:bg-surface-dark/50 flex justify-end gap-3 border-t border-gray-100 dark:border-hairline/30/70">
 <button
 onClick={onClose}
 className="px-4 py-2 text-sm font-medium text-text-primary dark:text-white bg-white dark:bg-surface-dark-elevated border border-hairline dark:border-hairline/30 rounded-xl hover:bg-surface-soft dark:hover:bg-surface-dark transition-colors"
 >
 Cancelar
 </button>
 <button
 onClick={handleAssign}
 disabled={loading || !selectedTemplate}
 className="px-4 py-2 text-sm font-medium text-white bg-brand-500 rounded-xl hover:bg-brand-600 transition-colors flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
 >
 {loading && <Loader2 size={16} className="animate-spin"/>}
 Asignar y Abrir
 </button>
 </div>
 </div>
 </div>
 );
}
