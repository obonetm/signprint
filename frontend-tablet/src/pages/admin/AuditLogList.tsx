import { useState, useEffect } from 'react';
import api, { API_BASE } from '../../lib/api';
import { ArrowLeft, Loader2, ShieldAlert, Filter, Monitor, User } from 'lucide-react';
import type { Document, AuditLog } from '../../types';
import { FilterBar } from '../../components/ui/FilterBar';
import { DOCUMENT_STATUS } from '../../types';


interface AuditLogListProps {
 onBack: () => void;
}

export function AuditLogList({ onBack }: AuditLogListProps) {
 const [documents, setDocuments] = useState<Document[]>([]);
 const [isLoading, setIsLoading] = useState(true);

 // Filtros
 const [searchTerm, setSearchTerm] = useState('');
 const [statusFilter, setStatusFilter] = useState('');
 const [pcFilter, setPcFilter] = useState('');
 const [operatorFilter, setOperatorFilter] = useState('');

 useEffect(() => {
 const fetchDocuments = async () => {
 try {
 // SEC-2: el servidor pagina; aquí se muestran las 500 operaciones más recientes (la auditoría completa está en Configuración)
 const response = await api.get<Document[]>(`${API_BASE}/api/documents`, { params: { limit: 500 } });
 setDocuments(response.data);
 } catch (error) {
 console.error('Error al cargar historial de operaciones:', error);
 } finally {
 setIsLoading(false);
 }
 };

 fetchDocuments();
 }, []);

 const getStatusBadge = (status: string) => {
 switch (status) {
 case DOCUMENT_STATUS.COMPLETED:
 return <span className="bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300 text-xs px-2.5 py-1 rounded-full font-medium">Firmado</span>;
 case DOCUMENT_STATUS.PROCESSING:
 return <span className="bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-300 text-xs px-2.5 py-1 rounded-full font-medium">En Proceso</span>;
 case DOCUMENT_STATUS.PENDING:
 return <span className="bg-surface-strong text-text-primary dark:bg-surface-dark-elevated dark:text-text-muted text-xs px-2.5 py-1 rounded-full font-medium">Pendiente</span>;
 case DOCUMENT_STATUS.CANCELLED:
 return <span className="bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300 text-xs px-2.5 py-1 rounded-full font-medium">Cancelado</span>;
 default:
 return <span className="bg-surface-strong text-text-primary dark:bg-surface-dark-elevated dark:text-text-muted text-xs px-2.5 py-1 rounded-full font-medium">{status}</span>;
 }
 };

 const getOperatorInfo = (doc: Document) => {
 if (!doc.auditLogs || doc.auditLogs.length === 0) return 'Ninguno';
 
 // Buscar log de firma, cancelación o bloqueo
 const signLog = doc.auditLogs.find((l: AuditLog) => l.eventType === 'DOCUMENT_SIGNED');
 if (signLog && signLog.operatorId !== 'SYSTEM') return signLog.operatorId;

 const cancelLog = doc.auditLogs.find((l: AuditLog) => l.eventType === 'DOCUMENT_CANCELLED');
 if (cancelLog && cancelLog.operatorId !== 'SYSTEM') {
 return cancelLog.operatorId === 'UNKNOWN' ? 'Desconocido' : cancelLog.operatorId;
 }

 const lockLog = doc.auditLogs.find((l: AuditLog) => l.eventType === 'DOCUMENT_LOCKED');
 if (lockLog && lockLog.operatorId !== 'SYSTEM') return lockLog.operatorId;

 if (doc.status === DOCUMENT_STATUS.CANCELLED) return 'Cancelado';
 return 'Pendiente';
 };

 const filteredDocuments = documents.filter((doc) => {
 const operator = getOperatorInfo(doc);
 const docText = `${doc.filename} ${doc.template?.name || ''} ${doc.status} ${doc.originPc} ${operator}`.toLowerCase();
 
 if (searchTerm && !docText.includes(searchTerm.toLowerCase())) return false;
 if (statusFilter && doc.status !== statusFilter) return false;
 if (pcFilter && doc.originPc !== pcFilter) return false;
 if (operatorFilter && operator !== operatorFilter) return false;

 return true;
 });

 const uniqueStatuses = Array.from(new Set(documents.map(d => d.status)));
 const uniquePcs = Array.from(new Set(documents.map(d => d.originPc)));
 const uniqueOperators = Array.from(new Set(documents.map(d => getOperatorInfo(d))));

 return (
 <div className="flex h-full bg-surface-soft dark:bg-surface-dark font-sans p-8 overflow-y-auto w-full">
 <div className="max-w-7xl mx-auto w-full">
 {/* Back Button */}
 <div className="mb-6 block w-full">
 <button
 onClick={onBack}
 className="inline-flex items-center gap-2 text-text-secondary hover:text-ink dark:text-text-neutral dark:hover:text-white transition-colors font-medium text-sm"
 >
 <ArrowLeft size={16} /> Volver a la Bandeja
 </button>
 </div>

 {/* Header */}
 <div className="flex justify-between items-center mb-8">
 <div>
 <h1 className="text-3xl font-bold text-ink dark:text-white">Registro de Operaciones</h1>
 <p className="text-text-secondary mt-1">Historial global de todos los documentos recibidos por la plataforma</p>
 </div>
 <div className="bg-brand-500/10 dark:bg-blue-900/20 text-brand-600 dark:text-blue-400 px-4 py-2 rounded-xl text-sm font-medium flex items-center gap-2 border border-blue-200 dark:border-blue-900/50">
 <ShieldAlert size={18} />
 Acceso IT
 </div>
 </div>

 {/* Filters */}
 <FilterBar
 searchTerm={searchTerm}
 onSearchChange={setSearchTerm}
 searchPlaceholder="Buscar documento, origen, profesional..."
 filters={[
 {
 id: 'status',
 value: statusFilter,
 onChange: setStatusFilter,
 options: uniqueStatuses,
 allLabel: 'Todos los Estados'
 },
 {
 id: 'pc',
 value: pcFilter,
 onChange: setPcFilter,
 options: uniquePcs,
 allLabel: 'Todos los Orígenes'
 },
 {
 id: 'operator',
 value: operatorFilter,
 onChange: setOperatorFilter,
 options: uniqueOperators,
 allLabel: 'Todos los Profesionales'
 }
 ]}
 />

 {/* Content */}
 <div className="bg-white dark:bg-surface-dark-elevated rounded-xl border border-hairline dark:border-hairline/30 overflow-x-auto mb-32">
 {isLoading ? (
 <div className="p-12 flex flex-col items-center justify-center text-text-neutral">
 <Loader2 className="animate-spin mb-4"size={32} />
 <p>Cargando registro...</p>
 </div>
 ) : filteredDocuments.length === 0 ? (
 <div className="p-12 text-center">
 <div className="bg-surface-soft dark:bg-surface-dark w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4">
 <Filter className="text-text-neutral"size={24} />
 </div>
 <h3 className="text-lg font-semibold text-ink dark:text-white mb-2">Sin resultados</h3>
 <p className="text-text-secondary max-w-sm mx-auto">
 No hay operaciones que coincidan con los filtros actuales.
 </p>
 </div>
 ) : (
 <table className="w-full text-left border-collapse">
 <thead>
 <tr className="bg-surface-soft dark:bg-surface-dark/50 border-b border-hairline dark:border-hairline/30">
 <th className="py-2 px-6 font-semibold text-text-secondary dark:text-text-neutral text-sm uppercase tracking-wider">
 Documento
 </th>
 <th className="py-2 px-6 font-semibold text-text-secondary dark:text-text-neutral text-sm uppercase tracking-wider">
 Estado
 </th>
 <th className="py-2 px-6 font-semibold text-text-secondary dark:text-text-neutral text-sm uppercase tracking-wider">
 PC Origen
 </th>
 <th className="py-2 px-6 font-semibold text-text-secondary dark:text-text-neutral text-sm uppercase tracking-wider">
  Profesional
 </th>
 <th className="py-2 px-6 font-semibold text-text-secondary dark:text-text-neutral text-sm uppercase tracking-wider text-right">
 Recepción
 </th>
 </tr>
 </thead>
 <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
 {filteredDocuments.map((doc) => (
 <tr key={doc.id} className="hover:bg-surface-soft/50 dark:hover:bg-surface-dark-elevated/50 transition-colors">
 <td className="py-2 px-6">
 <div className="flex items-center gap-2">
 <span className="font-medium text-ink dark:text-white truncate max-w-[200px] md:max-w-[300px]"title={doc.filename}>
 {doc.filename}
 </span>
 <span className="text-xs px-2 py-0.5 rounded-md bg-surface-strong text-text-secondary dark:bg-surface-dark-elevated dark:text-text-neutral whitespace-nowrap">
 {doc.template?.name || 'Sin plantilla'}
 </span>
 </div>
 </td>
 <td className="py-2 px-6">
 {getStatusBadge(doc.status)}
 </td>
 <td className="py-2 px-6">
 <div className="flex items-center gap-2 text-sm text-text-primary dark:text-text-muted font-mono whitespace-nowrap">
 <Monitor size={14} className="text-text-neutral"/>
 {doc.originPc}
 </div>
 </td>
 <td className="py-2 px-6">
 <div className="flex items-center gap-2 text-sm text-text-primary dark:text-text-muted whitespace-nowrap">
 <User size={14} className="text-text-neutral"/>
 <span className="font-medium">{getOperatorInfo(doc)}</span>
 </div>
 </td>
 <td className="py-2 px-6 text-sm text-text-secondary text-right whitespace-nowrap">
 {new Date(doc.createdAt).toLocaleString()}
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
