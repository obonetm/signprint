import { useState, useEffect } from 'react';
import { Monitor, Check, Trash2 } from 'lucide-react';
import api from '../../lib/api';
import { notify } from '../../lib/notify';

interface DeviceMapping {
 originPc: string;
 kioskGroup: string;
 printerName?: string;
}

interface DeviceMappingResponse {
 mappings: DeviceMapping[];
 activeOrigins: string[];
}

export function DeviceMappingManagement() {
 const [mappings, setMappings] = useState<DeviceMapping[]>([]);
 const [activeOrigins, setActiveOrigins] = useState<string[]>([]);
 const [loading, setLoading] = useState(true);
 
 // State for inline editing
 const [editingGroup, setEditingGroup] = useState<Record<string, string>>({});
 const [editingPrinter, setEditingPrinter] = useState<Record<string, string>>({});
 const [savingPc, setSavingPc] = useState<string | null>(null);

 const loadData = async () => {
 try {
 setLoading(true);
 const res = await api.get<DeviceMappingResponse>('/api/devices/mappings');
 setMappings(res.data.mappings);
 setActiveOrigins(res.data.activeOrigins);
 
 const newEditingGroup: Record<string, string> = {};
 const newEditingPrinter: Record<string, string> = {};
 res.data.mappings.forEach(m => {
 newEditingGroup[m.originPc] = m.kioskGroup;
 newEditingPrinter[m.originPc] = m.printerName || '';
 });
 setEditingGroup(newEditingGroup);
 setEditingPrinter(newEditingPrinter);
 } catch (err) {
 console.error('Error loading device mappings:', err);
 } finally {
 setLoading(false);
 }
 };

 useEffect(() => {
 loadData();
 }, []);

 const handleSave = async (originPc: string) => {
 const group = editingGroup[originPc];
 const printer = editingPrinter[originPc] || '';
 if (!group?.trim()) return;

 setSavingPc(originPc);
 try {
 await api.post('/api/devices/mappings', { 
 originPc, 
 kioskGroup: group.trim(),
 printerName: printer.trim() || undefined
 });
 await loadData();
 } catch (err) {
 console.error('Error saving device mapping:', err);
 notify.error('Error guardando enrutamiento');
 } finally {
 setSavingPc(null);
 }
 };

 const handleDelete = async (originPc: string) => {
 if (!confirm(`¿Eliminar enrutamiento para el equipo ${originPc}?`)) return;
 
 try {
 await api.delete(`/api/devices/mappings/${encodeURIComponent(originPc)}`);
 await loadData();
 } catch (err) {
 console.error('Error deleting device mapping:', err);
 notify.error('Error al eliminar enrutamiento');
 }
 };

 // Combine origins from documents and mappings to ensure all are listed
 const allPcs = Array.from(new Set([...activeOrigins, ...mappings.map(m => m.originPc)])).sort();

 if (loading) {
 return <div className="text-text-secondary">Cargando enrutamientos...</div>;
 }

 return (
  <div className="bg-surface-card dark:bg-surface-dark-elevated rounded-xl border border-hairline dark:border-hairline/30 p-8 md:p-10 transition-all duration-200">
  <div className="flex items-center gap-4 mb-8">
  <div className="w-12 h-12 rounded-full bg-indigo-100 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
  <Monitor size={24} />
  </div>
  <div>
  <h3 className="text-xl font-semibold text-ink dark:text-white">Enrutamiento de Dispositivos (Kioskos)</h3>
 <p className="text-sm text-text-secondary">
 Asigna los ordenadores (Agentes) a un grupo específico para que sus documentos solo aparezcan en la tableta correspondiente.
 </p>
 </div>
 </div>

  <div className="overflow-x-auto border border-hairline dark:border-hairline/20 rounded-lg">
  <table className="w-full text-left text-sm">
  <thead className="bg-surface-soft dark:bg-surface-dark text-text-secondary border-b border-hairline dark:border-hairline/20">
  <tr>
  <th className="px-4 py-3 font-semibold">Equipo Origen (PC)</th>
  <th className="px-4 py-3 font-semibold">Grupo de Kiosko Destino</th>
  <th className="px-4 py-3 font-semibold">Impresora Específica</th>
  <th className="px-4 py-3 font-semibold w-32">Acciones</th>
  </tr>
  </thead>
  <tbody>
 {allPcs.length === 0 && (
 <tr>
 <td colSpan={4} className="py-8 text-center text-text-secondary">
 No hay equipos registrados aún. Imprime un documento primero.
 </td>
 </tr>
 )}
 {allPcs.map(pc => {
 const mapping = mappings.find(m => m.originPc === pc);
 const isMapped = !!mapping;
 
 return (
  <tr key={pc} className="border-b border-hairline dark:border-hairline/20 last:border-0 hover:bg-surface-soft/50 dark:hover:bg-surface-dark/50 transition-colors">
  <td className="px-4 py-4 font-medium text-text-primary dark:text-white">
 {pc}
 {!activeOrigins.includes(pc) && isMapped && (
 <span className="ml-2 text-xs bg-surface-bg text-text-secondary px-2 py-0.5 rounded-full">
 Inactivo
 </span>
 )}
 </td>
 <td className="py-4 pr-4">
 <input
 type="text"
 placeholder="Ej: Consulta_1"
 value={editingGroup[pc] ?? ''}
 onChange={(e) => setEditingGroup(prev => ({ ...prev, [pc]: e.target.value }))}
  className="w-full max-w-xs px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md outline-none text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500 transition-all"
 />
 </td>
 <td className="py-4 pr-4">
 <input
 type="text"
 placeholder="Ej: HP_LaserJet"
 value={editingPrinter[pc] ?? ''}
 onChange={(e) => setEditingPrinter(prev => ({ ...prev, [pc]: e.target.value }))}
  className="w-full max-w-xs px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md outline-none text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500 transition-all"
 />
  </td>
  <td className="px-4 py-4">
  <div className="flex gap-2">
 <button
 onClick={() => handleSave(pc)}
 disabled={savingPc === pc || !editingGroup[pc]?.trim()}
 className="p-2 bg-indigo-50 text-indigo-600 hover:bg-indigo-100 rounded-md transition-all hover:-translate-y-[1px] disabled:opacity-50"
 title="Guardar asignación"
 >
 <Check size={18} />
 </button>
 {isMapped && (
 <button
 onClick={() => handleDelete(pc)}
 className="p-2 bg-red-50 text-red-600 hover:bg-red-100 rounded-md transition-all hover:-translate-y-[1px]"
 title="Eliminar asignación"
 >
 <Trash2 size={18} />
 </button>
 )}
 </div>
 </td>
 </tr>
 );
 })}
 </tbody>
 </table>
 </div>
 <div className="mt-4 p-4 bg-brand-500/10 text-blue-800 dark:bg-blue-900/20 dark:text-blue-300 rounded-lg text-sm">
 <strong>Para configurar una tableta:</strong> Abre la aplicación web en la tableta con el parámetro de URL correspondiente, por ejemplo: 
 <code className="mx-1 px-1.5 py-0.5 bg-blue-100 dark:bg-blue-900/40 rounded">http://servidor/?kioskGroup=Consulta_1</code>
 </div>
 </div>
 );
}
