import { useCallback, useEffect, useState } from 'react';
import { ScrollText, ShieldCheck, ShieldAlert, Loader2, Download, RefreshCw, ChevronLeft, ChevronRight } from 'lucide-react';
import api from '../../lib/api';

/**
 * Registro de auditoría del departamento (M10-lectura / M10-integridad). Solo IT: el servidor lo exige
 * (403 a cualquier otro rol); aquí solo se oculta la pestaña.
 */

interface AuditRow {
  id: string;
  timestamp: string;
  eventType: string;
  operatorId: string;
  documentId: string | null;
  description: string;
  chainSeq: number | null;
  hash: string | null;
}

interface AuditPage {
  items: AuditRow[];
  total: number;
  page: number;
  pageSize: number;
}

interface ChainResult {
  ok: boolean;
  checked: number;
  head: { chainSeq: number; hash: string; timestamp: string } | null;
  firstBroken?: { id: string; chainSeq: number | null; timestamp: string; reason: string };
  verifiedAt: string;
}

interface Filters {
  from: string;
  to: string;
  eventType: string;
  operatorId: string;
  documentId: string;
}

const EMPTY_FILTERS: Filters = { from: '', to: '', eventType: '', operatorId: '', documentId: '' };
const PAGE_SIZE = 50;

const BREAK_REASONS: Record<string, string> = {
  HASH_MISMATCH: 'el contenido del registro fue modificado',
  PREV_HASH_MISMATCH: 'el registro no enlaza con el anterior',
  SEQUENCE_GAP: 'falta un registro anterior (borrado)',
  UNCHAINED_RECORD: 'hay un registro insertado fuera del sistema',
};

const inputClass = 'w-full px-3 py-2 rounded-md border border-hairline bg-white text-sm text-ink';

export function AuditLogViewer() {
  const [draft, setDraft] = useState<Filters>(EMPTY_FILTERS);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AuditPage | null>(null);
  const [eventTypes, setEventTypes] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [chain, setChain] = useState<ChainResult | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [exporting, setExporting] = useState(false);

  const params = useCallback((f: Filters) =>
    Object.fromEntries(Object.entries(f).filter(([, v]) => v.trim() !== '')), []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api.get<AuditPage>('/api/audit', { params: { ...params(filters), page, pageSize: PAGE_SIZE } })
      .then(res => { if (!cancelled) setData(res.data); })
      .catch(err => { if (!cancelled) setError(err?.response?.data?.error ?? 'No se pudo cargar el registro de auditoría.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [filters, page, params]);

  const verify = useCallback(() => {
    setVerifying(true);
    api.get<ChainResult>('/api/audit/verify')
      .then(res => setChain(res.data))
      .catch(() => setChain(null))
      .finally(() => setVerifying(false));
  }, []);

  useEffect(() => {
    verify();
    api.get<string[]>('/api/audit/event-types').then(res => setEventTypes(res.data)).catch(() => setEventTypes([]));
  }, [verify]);

  const applyFilters = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setFilters(draft);
  };

  const resetFilters = () => {
    setDraft(EMPTY_FILTERS);
    setPage(1);
    setFilters(EMPTY_FILTERS);
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      const res = await api.get<Blob>('/api/audit/export.csv', { params: params(filters), responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = `auditoria-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      URL.revokeObjectURL(url);
      if (res.headers['x-truncated'] === 'true') {
        alert(`La exportación se ha limitado a los primeros registros de ${res.headers['x-total-count']}. Acote las fechas para exportar el resto.`);
      }
    } catch {
      alert('No se pudo exportar el registro de auditoría.');
    } finally {
      setExporting(false);
    }
  };

  /** ADR-0020: la cadena completa y sus anclas, para tools/audit-verify (sin filtros: se verifica entera). */
  const exportVerifiable = async () => {
    setExporting(true);
    try {
      const res = await api.get<Blob>('/api/audit/export.json', { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = `auditoria-verificable-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      alert('No se pudo descargar la exportación verificable.');
    } finally {
      setExporting(false);
    }
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const set = (key: keyof Filters) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setDraft(d => ({ ...d, [key]: e.target.value }));

  return (
    <div className="bg-surface-card rounded-xl border border-hairline p-6 md:p-8">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-full bg-orange-100 text-orange-600 flex items-center justify-center">
            <ScrollText size={24} />
          </div>
          <div>
            <h3 className="text-xl font-semibold text-ink">Auditoría</h3>
            <p className="text-sm text-text-secondary">Registro de eventos del departamento, encadenado con hash para detectar manipulaciones.</p>
          </div>
        </div>
        <div className="flex gap-2">
          <button
            onClick={exportCsv}
            disabled={exporting}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md border border-hairline text-sm font-medium text-ink hover:bg-surface-strong disabled:opacity-50"
          >
            {exporting ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />} Exportar CSV
          </button>
          <button
            onClick={() => { void exportVerifiable(); }}
            disabled={exporting}
            title="Cadena completa y anclas selladas, para comprobarla fuera del servidor con tools/audit-verify"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md border border-hairline text-sm font-medium text-ink hover:bg-surface-strong disabled:opacity-50"
          >
            <Download size={16} /> Exportación verificable
          </button>
        </div>
      </div>

      {/* Integridad */}
      <div
        role="status"
        className={`mb-6 p-4 rounded-md border flex flex-wrap items-center justify-between gap-3 ${
          chain === null ? 'border-hairline'
            : chain.ok ? 'border-green-300 bg-green-50'
            : 'border-red-300 bg-red-50'}`}
      >
        <div className="flex items-start gap-3 text-sm">
          {chain === null ? (
            <span className="text-text-secondary">{verifying ? 'Comprobando la integridad…' : 'No se pudo comprobar la integridad.'}</span>
          ) : chain.ok ? (
            <>
              <ShieldCheck size={20} className="text-green-600 shrink-0" />
              <div>
                <p className="font-semibold text-green-700">Integridad verificada: {chain.checked} registros sin alteraciones.</p>
                {chain.head && (
                  <p className="text-text-secondary font-mono text-xs mt-1 break-all" title="Anote este valor fuera del sistema para detectar también el borrado de los últimos registros">
                    Último eslabón #{chain.head.chainSeq}: {chain.head.hash}
                  </p>
                )}
              </div>
            </>
          ) : (
            <>
              <ShieldAlert size={20} className="text-red-600 shrink-0" />
              <div>
                <p className="font-semibold text-red-700">
                  Cadena rota en el registro {chain.firstBroken?.chainSeq != null ? `#${chain.firstBroken.chainSeq}` : chain.firstBroken?.id}
                  {chain.firstBroken && ` (${new Date(chain.firstBroken.timestamp).toLocaleString()})`}: {BREAK_REASONS[chain.firstBroken?.reason ?? ''] ?? chain.firstBroken?.reason}.
                </p>
                <p className="text-text-secondary text-xs mt-1">
                  {chain.checked} registros anteriores son íntegros. Avise al responsable de seguridad y conserve una copia de la base de datos.
                </p>
              </div>
            </>
          )}
        </div>
        <button
          onClick={verify}
          disabled={verifying}
          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md border border-hairline text-xs font-medium hover:bg-surface-strong disabled:opacity-50"
        >
          <RefreshCw size={14} className={verifying ? 'animate-spin' : ''} /> Verificar
        </button>
      </div>

      {/* Filtros */}
      <form onSubmit={applyFilters} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 mb-4">
        <label className="text-xs text-text-secondary">Desde
          <input type="date" value={draft.from} onChange={set('from')} className={inputClass} />
        </label>
        <label className="text-xs text-text-secondary">Hasta
          <input type="date" value={draft.to} onChange={set('to')} className={inputClass} />
        </label>
        <label className="text-xs text-text-secondary">Evento
          <select value={draft.eventType} onChange={set('eventType')} className={inputClass}>
            <option value="">Todos</option>
            {eventTypes.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
        <label className="text-xs text-text-secondary">Profesional
          <input value={draft.operatorId} onChange={set('operatorId')} maxLength={200} placeholder="ID de operador" className={inputClass} />
        </label>
        <label className="text-xs text-text-secondary">Documento
          <input value={draft.documentId} onChange={set('documentId')} maxLength={64} placeholder="ID de documento" className={inputClass} />
        </label>
        <div className="sm:col-span-2 lg:col-span-5 flex gap-2 justify-end">
          <button type="button" onClick={resetFilters} className="px-4 py-2 rounded-md text-sm text-text-secondary hover:bg-surface-strong">Limpiar</button>
          <button type="submit" className="px-4 py-2 rounded-md bg-brand-500 text-white text-sm font-semibold hover:opacity-90">Filtrar</button>
        </div>
      </form>

      {/* Tabla */}
      <div className="rounded-md border border-hairline overflow-x-auto">
        {loading ? (
          <div className="p-10 flex items-center justify-center text-text-neutral"><Loader2 className="animate-spin mr-2" size={20} /> Cargando…</div>
        ) : error ? (
          <div className="p-10 text-center text-red-600 text-sm">{error}</div>
        ) : !data || data.items.length === 0 ? (
          <div className="p-10 text-center text-text-secondary text-sm">No hay eventos que coincidan con los filtros.</div>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="bg-surface-soft text-xs uppercase tracking-wider text-text-secondary">
              <tr>
                <th className="py-2 px-3">#</th>
                <th className="py-2 px-3">Fecha</th>
                <th className="py-2 px-3">Evento</th>
                <th className="py-2 px-3">Profesional</th>
                <th className="py-2 px-3">Documento</th>
                <th className="py-2 px-3">Descripción</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.items.map(row => (
                <tr
                  key={row.id}
                  className={chain?.firstBroken?.id === row.id ? 'bg-red-50' : 'hover:bg-surface-soft/50'}
                >
                  <td className="py-2 px-3 font-mono text-xs text-text-neutral" title={row.hash ?? 'sin sellar'}>{row.chainSeq ?? '—'}</td>
                  <td className="py-2 px-3 whitespace-nowrap text-text-secondary">{new Date(row.timestamp).toLocaleString()}</td>
                  <td className="py-2 px-3 whitespace-nowrap font-medium text-ink">{row.eventType}</td>
                  <td className="py-2 px-3 whitespace-nowrap font-mono text-xs">{row.operatorId}</td>
                  <td className="py-2 px-3 font-mono text-xs text-text-secondary" title={row.documentId ?? ''}>{row.documentId ? `${row.documentId.slice(0, 8)}…` : '—'}</td>
                  <td className="py-2 px-3 text-text-primary">{row.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Paginación */}
      {data && data.total > 0 && (
        <div className="flex items-center justify-between mt-4 text-sm text-text-secondary">
          <span>{data.total} eventos · página {data.page} de {totalPages}</span>
          <div className="flex gap-2">
            <button
              onClick={() => setPage(p => Math.max(1, p - 1))}
              disabled={page <= 1 || loading}
              className="p-2 rounded-md border border-hairline disabled:opacity-40"
              aria-label="Página anterior"
            >
              <ChevronLeft size={16} />
            </button>
            <button
              onClick={() => setPage(p => Math.min(totalPages, p + 1))}
              disabled={page >= totalPages || loading}
              className="p-2 rounded-md border border-hairline disabled:opacity-40"
              aria-label="Página siguiente"
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
