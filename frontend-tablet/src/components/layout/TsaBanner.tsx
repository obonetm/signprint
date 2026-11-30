import { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';
import api from '../../lib/api';
import { parseTsaStatus, tsaWarning, type TsaStatus } from '../../lib/tsa-status';

/** Cada cuánto se vuelve a consultar (la TSA se configura en el servidor, no en la tablet). */
const REFRESH_MS = 5 * 60 * 1000;

/**
 * ADR-0017: aviso fijo en el panel de IT mientras no haya TSA configurada (los documentos se sellan con la hora del
 * servidor) o queden documentos del departamento sin sello de tiempo. Desaparece al configurar la TSA y completarse el
 * sello posterior. No se puede cerrar.
 */
export function TsaBanner() {
  const [status, setStatus] = useState<TsaStatus | null>(null);
  const warning = tsaWarning(status);

  useEffect(() => {
    let active = true;
    const load = () => {
      api.get('/api/health/details')
        .then(res => { if (active) setStatus(parseTsaStatus(res.data)); })
        .catch(() => { /* sin acceso al detalle: no hay aviso que mostrar */ });
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => { active = false; clearInterval(timer); };
  }, []);

  if (!warning) return null;
  return (
    <div role="status" className="bg-amber-100 text-amber-900 border-b border-amber-300 px-4 py-2 flex items-center justify-center gap-2 text-sm font-medium z-40">
      <Clock size={16} className="shrink-0" />
      <span>{warning}</span>
    </div>
  );
}
