import { useEffect, useState } from 'react';
import { Download, Loader2, X } from 'lucide-react';
import api from '../../lib/api';
import { apiErrorMessage } from '../../lib/api-error';
import { notify } from '../../lib/notify';
import type { TemplateSummary } from '../../types';

/**
 * Plantillas globales publicadas por SuperAdmin: IT importa una como copia propia del departamento, que después
 * edita como cualquier otra plantilla (palabras clave, lectura completa y caducidad no se copian).
 */
export function GlobalTemplateImport({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const [globals, setGlobals] = useState<TemplateSummary[] | null>(null);
  const [importingId, setImportingId] = useState<string | null>(null);

  useEffect(() => {
    api.get<TemplateSummary[]>('/api/templates/global')
      .then(res => setGlobals(res.data))
      .catch(err => { setGlobals([]); notify.error(apiErrorMessage(err, 'No se pudieron cargar las plantillas globales.')); });
  }, []);

  const importOne = async (template: TemplateSummary) => {
    setImportingId(template.id);
    try {
      await api.post('/api/templates/import-global', { globalTemplateId: template.id });
      notify.success(`«${template.name}» importada. Revise sus palabras clave y opciones antes de usarla.`);
      onImported();
    } catch (err) {
      notify.error(apiErrorMessage(err, 'No se pudo importar la plantilla.'));
    } finally {
      setImportingId(null);
    }
  };

  return (
    <div className="bg-white rounded-xl border border-hairline p-6 mb-6" aria-label="Plantillas globales">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-ink">Plantillas globales</h2>
        <button type="button" onClick={onClose} className="h-11 w-11 flex items-center justify-center rounded-xl hover:bg-surface-soft" title="Cerrar"><X size={18} /></button>
      </div>
      {globals === null && <Loader2 className="animate-spin text-text-neutral" size={24} />}
      {globals?.length === 0 && <p className="text-text-secondary text-sm">No hay plantillas globales publicadas.</p>}
      {globals && globals.length > 0 && (
        <ul className="divide-y divide-gray-100">
          {globals.map(t => (
            <li key={t.id} className="flex items-center gap-4 py-3">
              <div className="flex-1 min-w-0 font-medium text-ink truncate">{t.name}</div>
              <button
                type="button" onClick={() => void importOne(t)} disabled={importingId !== null} aria-label={`Importar ${t.name}`}
                className="h-11 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-medium flex items-center gap-2 disabled:opacity-50"
              >
                {importingId === t.id ? <Loader2 className="animate-spin" size={18} /> : <Download size={18} />} Importar
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
