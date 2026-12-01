import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { FileText, Loader2, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import api from '../../lib/api';
import { apiErrorMessage } from '../../lib/api-error';
import { notify } from '../../lib/notify';
import { initialEditorData } from '../../pages/it/TemplateBuilder';
import type { SuperAdminTenant, Template, TemplateSummary } from '../../types';

const LazyTemplateEditor = React.lazy(() =>
  import('../it/TemplateEditor').then(m => ({ default: m.TemplateEditor }))
);

const BASE = '/api/superadmin/templates';
const SA_BASE = '/api/superadmin';
const formatDay = (iso: string) => new Date(iso).toLocaleDateString('es-ES');

type EditorState =
  | { mode: 'create' }
  | { mode: 'edit'; template: Template };

/**
 * Plantillas globales: SuperAdmin puede crearlas y editarlas directamente con el editor visual completo, o
 * publicar como global una copia de la plantilla de un departamento, y retirarlas. El IT de cada departamento
 * las importa como copia propia desde su lista de plantillas.
 */
export const SuperAdminGlobalTemplatesView: React.FC = () => {
  const [globals, setGlobals] = useState<TemplateSummary[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [tenants, setTenants] = useState<SuperAdminTenant[]>([]);
  const [tenantId, setTenantId] = useState('');
  const [tenantTemplates, setTenantTemplates] = useState<TemplateSummary[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);

  const load = () => {
    setLoadFailed(false);
    api.get<TemplateSummary[]>(BASE)
      .then(res => setGlobals(res.data))
      .catch(err => { setLoadFailed(true); notify.error(apiErrorMessage(err, 'No se pudieron cargar las plantillas globales.')); });
    api.get<SuperAdminTenant[]>(`${SA_BASE}/tenants`)
      .then(res => setTenants(res.data))
      .catch(() => { /* el error ya lo ve en la lista principal */ });
  };
  useEffect(load, []);

  const chooseTenant = (id: string) => {
    setTenantId(id);
    setTenantTemplates(null);
    if (!id) return;
    api.get<TemplateSummary[]>(`${SA_BASE}/tenants/${encodeURIComponent(id)}/templates`)
      .then(res => setTenantTemplates(res.data))
      .catch(err => { setTenantTemplates([]); notify.error(apiErrorMessage(err, 'No se pudieron cargar las plantillas del departamento.')); });
  };

  const openEdit = async (summary: TemplateSummary) => {
    setBusyId(summary.id);
    try {
      const { data } = await api.get<Template>(`${BASE}/${encodeURIComponent(summary.id)}`);
      setEditor({ mode: 'edit', template: data });
    } catch (err) {
      notify.error(apiErrorMessage(err, 'No se pudo abrir la plantilla global.'));
    } finally {
      setBusyId(null);
    }
  };

  const publish = async (template: TemplateSummary) => {
    setBusyId(template.id);
    try {
      const { data } = await api.post<TemplateSummary>(BASE, { tenantId, templateId: template.id });
      setGlobals(list => [...(list ?? []), data].sort((a, b) => a.name.localeCompare(b.name)));
      notify.success(`«${template.name}» publicada como plantilla global.`);
    } catch (err) {
      notify.error(apiErrorMessage(err, 'No se pudo publicar la plantilla.'));
    } finally {
      setBusyId(null);
    }
  };

  const withdraw = async (template: TemplateSummary) => {
    if (!window.confirm(`¿Retirar «${template.name}» de las plantillas globales? Las copias ya importadas por los departamentos no cambian.`)) return;
    setBusyId(template.id);
    try {
      await api.delete(`${BASE}/${encodeURIComponent(template.id)}`);
      setGlobals(list => (list ?? []).filter(t => t.id !== template.id));
      notify.success(`«${template.name}» retirada.`);
    } catch (err) {
      notify.error(apiErrorMessage(err, 'No se pudo retirar la plantilla.'));
    } finally {
      setBusyId(null);
    }
  };

  const editorInitial = useMemo(
    () => (editor ? initialEditorData(editor.mode, editor.mode === 'edit' ? editor.template : null, BASE) : null),
    [editor],
  );

  if (editor && editorInitial) {
    return (
      <Suspense fallback={<div className="flex justify-center py-12"><Loader2 className="animate-spin text-purple-600" size={32} /></div>}>
        <LazyTemplateEditor
          viewMode={editor.mode}
          templateId={editor.mode === 'edit' ? editor.template.id : undefined}
          apiBasePath={BASE}
          allowPdfReplaceOnEdit
          {...editorInitial}
          onClose={() => { setEditor(null); load(); }}
        />
      </Suspense>
    );
  }

  if (!globals) {
    return loadFailed ? (
      <div className="flex flex-col items-center gap-4 py-12 text-text-secondary">
        <p>No se pudieron cargar las plantillas globales.</p>
        <button type="button" onClick={load} className="h-11 px-4 rounded-xl border border-brand-200 bg-surface-base text-brand-600 font-medium">Reintentar</button>
      </div>
    ) : (
      <div className="flex justify-center py-12"><Loader2 className="animate-spin text-purple-600" size={32} /></div>
    );
  }

  return (
    <div className="p-8 max-w-5xl mx-auto h-full overflow-y-auto space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-text-primary">Plantillas globales</h1>
          <p className="text-text-secondary mt-1">Plantillas que el IT de cualquier departamento puede importar como copia propia.</p>
        </div>
        <button
          type="button"
          onClick={() => setEditor({ mode: 'create' })}
          className="h-11 px-5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-medium flex items-center gap-2 shadow-sm"
        >
          <Plus size={20} /> Crear nueva
        </button>
      </div>

      <section className="bg-surface-base border border-brand-200 rounded-2xl p-6 shadow-sm">
        {globals.length === 0 ? (
          <p className="text-text-secondary">Todavía no hay plantillas globales. Crea una nueva o publica una desde un departamento.</p>
        ) : (
          <ul className="divide-y divide-brand-100">
            {globals.map(t => (
              <li key={t.id} className="flex items-center gap-4 py-3">
                <FileText size={20} className="text-brand-500 shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="font-medium text-text-primary truncate">{t.name}</div>
                  <div className="text-xs text-text-secondary">
                    Publicada el {formatDay(t.createdAt)}
                    {t.hasPdf ? '' : ' · sin PDF base'}
                    {t.requireFullRead ? ' · lectura obligatoria' : ''}
                    {t.expirationHours ? ` · ${t.expirationHours} h` : ''}
                    {t.keywords && t.keywords.length > 0 ? ` · ${t.keywords.join(', ')}` : ''}
                  </div>
                </div>
                <button
                  type="button" onClick={() => void openEdit(t)} disabled={busyId === t.id} aria-label={`Editar ${t.name}`} title="Editar"
                  className="h-11 px-3 flex items-center gap-1.5 rounded-xl text-brand-600 hover:bg-brand-50 font-medium text-sm disabled:opacity-50"
                >
                  <Pencil size={16} /> Editar
                </button>
                <button
                  type="button" onClick={() => void withdraw(t)} disabled={busyId === t.id} aria-label={`Retirar ${t.name}`} title="Retirar"
                  className="h-11 w-11 flex items-center justify-center rounded-xl text-text-neutral hover:text-status-error hover:bg-red-50 disabled:opacity-50"
                >
                  {busyId === t.id ? <Loader2 className="animate-spin" size={18} /> : <Trash2 size={18} />}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="bg-surface-base border border-brand-200 rounded-2xl p-6 shadow-sm space-y-4">
        <h2 className="text-lg font-bold text-text-primary">Publicar desde un departamento</h2>
        <div>
          <label htmlFor="sa-gt-tenant" className="block text-sm font-medium text-text-secondary mb-1">Departamento</label>
          <select
            id="sa-gt-tenant" value={tenantId} onChange={e => chooseTenant(e.target.value)}
            className="w-full h-11 px-3 rounded-xl border border-brand-200 bg-surface-base text-text-primary"
          >
            <option value="">Elija un departamento…</option>
            {tenants.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </div>
        {tenantId && tenantTemplates === null && <Loader2 className="animate-spin text-purple-600" size={24} />}
        {tenantTemplates && tenantTemplates.length === 0 && <p className="text-text-secondary">Este departamento no tiene plantillas.</p>}
        {tenantTemplates && tenantTemplates.length > 0 && (
          <ul className="divide-y divide-brand-100">
            {tenantTemplates.map(t => (
              <li key={t.id} className="flex items-center gap-4 py-3">
                <div className="flex-1 min-w-0 font-medium text-text-primary truncate">{t.name}</div>
                <button
                  type="button" onClick={() => void publish(t)} disabled={busyId === t.id} aria-label={`Publicar ${t.name}`}
                  className="h-11 px-4 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-medium flex items-center gap-2 disabled:opacity-50"
                >
                  {busyId === t.id ? <Loader2 className="animate-spin" size={18} /> : <Upload size={18} />} Publicar
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
};
