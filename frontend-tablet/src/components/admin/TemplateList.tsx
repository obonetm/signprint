import { useState, useEffect } from 'react';
import { Loader2, Plus, Edit2, Trash2, FileText, Calendar, ArrowLeft } from 'lucide-react';
import api, { API_BASE } from '../../lib/api';
import { notify } from '../../lib/notify';
import type { Template } from '../../types';


interface TemplateListProps {
 onBack?: () => void;
 onCreateNew: () => void;
 onEdit: (template: Template) => void;
}

export function TemplateList({ onBack, onCreateNew, onEdit }: TemplateListProps) {
 const [templates, setTemplates] = useState<Template[]>([]);
 const [isLoading, setIsLoading] = useState(false);

 useEffect(() => {
 fetchTemplates();
 }, []);

 const fetchTemplates = async () => {
 setIsLoading(true);
 try {
 const { data } = await api.get<Template[]>(`${API_BASE}/api/templates`);
 setTemplates(data);
 } catch (e) {
 console.error('Error fetching templates', e);
 } finally {
 setIsLoading(false);
 }
 };

 const handleDelete = async (id: string) => {
 if (window.confirm('¿Estás seguro de que quieres eliminar esta plantilla?')) {
 try {
 await api.delete(`${API_BASE}/api/templates/${id}`);
 fetchTemplates();
 } catch (error) {
 console.error('Error al eliminar la plantilla:', error);
 notify.error('Error al eliminar la plantilla');
 }
 }
 };

 return (
 <div className="flex h-screen bg-surface-soft dark:bg-surface-dark font-sans p-8 overflow-y-auto w-full">
 <div className="max-w-7xl mx-auto w-full">
 {onBack && (
 <div className="mb-6 block w-full">
 <button
 onClick={onBack}
 className="inline-flex items-center gap-2 text-text-secondary hover:text-ink dark:text-text-neutral dark:hover:text-white transition-colors font-medium text-sm"
 >
 <ArrowLeft size={16} /> Volver a la Bandeja
 </button>
 </div>
 )}
 <div className="flex justify-between items-center mb-8">
 <div>
 <h1 className="text-3xl font-bold text-ink dark:text-white">Plantillas</h1>
 <p className="text-text-secondary mt-1">Gestiona las plantillas interactivas</p>
 </div>
 <button
 onClick={onCreateNew}
 className="bg-blue-600 hover:bg-blue-700 text-white px-5 py-2.5 rounded-xl font-medium flex items-center gap-2 transition-colors"
 >
 <Plus size={20} /> Crear Nueva
 </button>
 </div>

 <div className="bg-white dark:bg-surface-dark-elevated rounded-xl border border-hairline dark:border-hairline/30 overflow-x-auto">
 {isLoading ? (
 <div className="flex justify-center items-center h-48 text-text-neutral">
 <Loader2 size={32} className="animate-spin"/>
 </div>
 ) : templates.length === 0 ? (
 <div className="flex flex-col items-center justify-center h-64 text-text-secondary">
 <FileText size={48} className="mb-4 opacity-20"/>
 <p>No hay plantillas creadas todavía.</p>
 <button onClick={onCreateNew} className="mt-4 text-brand-600 hover:underline">Empieza creando una</button>
 </div>
 ) : (
 <table className="w-full text-left border-collapse">
 <thead>
 <tr className="bg-surface-soft dark:bg-surface-dark-elevated/50 border-b border-hairline dark:border-hairline/30">
 <th className="py-4 px-6 font-semibold text-text-secondary dark:text-text-muted text-sm">Nombre</th>
 <th className="py-4 px-6 font-semibold text-text-secondary dark:text-text-muted text-sm">Keywords (Reglas)</th>
 <th className="py-4 px-6 font-semibold text-text-secondary dark:text-text-muted text-sm">Creación</th>
 <th className="py-4 px-6 font-semibold text-text-secondary dark:text-text-muted text-sm text-right">Acciones</th>
 </tr>
 </thead>
 <tbody>
 {templates.map(t => (
 <tr key={t.id} className="border-b border-gray-100 dark:border-hairline/30/50 hover:bg-surface-soft/50 dark:hover:bg-surface-dark/20 transition-colors">
 <td className="py-4 px-6">
 <div className="font-medium text-ink dark:text-white">{t.name}</div>
 <div className="text-xs text-text-secondary mt-0.5">ID: {t.id}</div>
 </td>
 <td className="py-4 px-6">
 <div className="flex flex-wrap gap-1">
 {t.rules && t.rules.length > 0 ? t.rules.map((r) => (
 <span key={r.id ?? r.keyword} className="bg-blue-100 text-blue-800 text-xs px-2 py-0.5 rounded-full dark:bg-brand-500/10 dark:text-blue-300">
 {r.keyword}
 </span>
 )) : <span className="text-xs text-text-neutral">Sin reglas</span>}
 </div>
 </td>
 <td className="py-4 px-6 text-text-secondary dark:text-text-neutral text-sm">
 <div className="flex items-center gap-2">
 <Calendar size={14} />
 {t.createdAt ? new Date(t.createdAt).toLocaleDateString() : '—'}
 </div>
 </td>
 <td className="py-4 px-6 text-right">
 <div className="flex items-center justify-end gap-2">
 <button
 onClick={() => onEdit(t)}
 className="inline-flex items-center gap-1.5 text-brand-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 font-medium text-sm transition-colors bg-brand-500/10 hover:bg-blue-100 dark:bg-brand-500/10 dark:hover:bg-blue-900/50 px-3 py-1.5 rounded-lg"
 >
 <Edit2 size={14} /> Editar
 </button>
 <button
 onClick={() => handleDelete(t.id)}
 className="inline-flex items-center gap-1.5 text-red-600 hover:text-red-800 dark:text-red-400 dark:hover:text-red-300 font-medium text-sm transition-colors bg-red-50 hover:bg-red-100 dark:bg-red-900/30 dark:hover:bg-red-900/50 px-3 py-1.5 rounded-lg"
 >
 <Trash2 size={14} /> Eliminar
 </button>
 </div>
 </td>
 </tr>
 ))}
 </tbody>
 </table>
 )}
 </div>
 </div>
 </div>
 );
}
