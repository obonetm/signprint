import { useState } from 'react';
import { UserSearch } from 'lucide-react';
import api from '../../lib/api';
import { notify } from '../../lib/notify';

/**
 * F3 · Derechos del interesado (RGPD). IT busca por NHC o DNI/NIE los documentos de un paciente y descarga
 * un ZIP para el derecho de acceso. La supresión no es posible mientras dure el plazo de conservación: se
 * muestra hasta cuándo, por documento. Cada consulta queda en la auditoría (sin el identificador).
 */

interface SubjectDoc {
  id: string; template: string | null; status: string; createdAt: string; signedAt: string | null;
  consent: string | null; purged: boolean; retainUntil: string; verificationCode: string | null;
}
const day = (d: string | null) => (d ? new Date(d).toLocaleDateString('es-ES') : '—');
const errorOf = (err: unknown, fallback: string) =>
  (err as { response?: { data?: { error?: string } } })?.response?.data?.error || fallback;
const input = 'px-3 py-2 rounded-md border border-hairline dark:border-hairline/30 bg-surface-bg dark:bg-surface-dark text-sm';

export function DataSubjectRights() {
  const [nhc, setNhc] = useState('');
  const [dni, setDni] = useState('');
  const [docs, setDocs] = useState<SubjectDoc[] | null>(null);
  const [years, setYears] = useState(5);
  const [busy, setBusy] = useState(false);
  const query = () => ({ ...(nhc.trim() ? { nhc: nhc.trim() } : {}), ...(dni.trim() ? { dni: dni.trim().toUpperCase() } : {}) });

  const search = async () => {
    setBusy(true);
    try {
      const { data } = await api.post<{ documents: SubjectDoc[]; retentionYears: number; truncated: boolean }>('/api/data-subject/search', query());
      setDocs(data.documents); setYears(data.retentionYears);
      if (data.truncated) notify.info('Hay más de 200 documentos: se muestran los 200 primeros.');
    } catch (err) {
      notify.error(errorOf(err, 'No se pudo buscar'));
    } finally {
      setBusy(false);
    }
  };

  const exportZip = async () => {
    setBusy(true);
    try {
      const res = await api.post('/api/data-subject/export', query(), { responseType: 'blob' });
      const url = URL.createObjectURL(res.data as Blob);
      const a = document.createElement('a');
      a.href = url; a.download = `derecho-acceso-${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      notify.error('No se pudo generar la exportación');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-surface-card dark:bg-surface-dark-elevated rounded-xl border border-hairline dark:border-hairline/30 p-8 md:p-10 mt-6">
      <div className="max-w-4xl space-y-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-full bg-violet-100 dark:bg-violet-900/30 text-violet-600 flex items-center justify-center"><UserSearch size={24} /></div>
          <div>
            <h3 className="text-xl font-semibold text-ink dark:text-white">Derechos del paciente (RGPD)</h3>
            <p className="text-sm text-text-secondary">
              Derecho de acceso: busque por NHC o DNI/NIE y descargue sus documentos firmados con un resumen. La supresión no es posible hasta
              cumplir el plazo de conservación ({years} años, Ley 41/2002 art. 17); después el sistema los elimina automáticamente.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2 items-end">
          <label className="flex flex-col gap-1 text-sm">NHC<input id="subject-nhc" className={input} maxLength={20} value={nhc} onChange={e => setNhc(e.target.value)} /></label>
          <label className="flex flex-col gap-1 text-sm">DNI/NIE<input id="subject-dni" className={input} maxLength={20} value={dni} onChange={e => setDni(e.target.value)} /></label>
          <button className="px-4 py-2 rounded-md bg-brand-500 text-white text-sm font-semibold disabled:opacity-50" disabled={busy || (!nhc.trim() && !dni.trim())} onClick={() => { void search(); }}>Buscar</button>
          {docs && docs.length > 0 && (
            <button className="px-4 py-2 rounded-md border border-brand-500/40 text-brand-600 text-sm font-semibold disabled:opacity-50" disabled={busy} onClick={() => { void exportZip(); }}>Descargar ZIP</button>
          )}
        </div>
        {docs && (docs.length === 0 ? <p className="text-sm text-text-secondary">No hay documentos de ese paciente en este departamento.</p> : (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-text-secondary"><th className="py-1">Documento</th><th>Firmado</th><th>Estado</th><th>Consentimiento</th><th>Conservar hasta</th></tr></thead>
            <tbody>
              {docs.map(d => (
                <tr key={d.id} className="border-t border-hairline dark:border-hairline/30">
                  <td className="py-2">{d.template ?? 'Sin plantilla'}<span className="block text-xs text-text-neutral">{d.verificationCode ?? d.id.slice(0, 8)}</span></td>
                  <td>{day(d.signedAt)}</td>
                  <td>{d.purged ? 'Purgado' : d.status}</td>
                  <td>{d.consent ?? '—'}</td>
                  <td>{day(d.retainUntil)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
      </div>
    </div>
  );
}
