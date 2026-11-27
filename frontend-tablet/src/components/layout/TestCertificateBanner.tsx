import { useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import api from '../../lib/api';
import { parseSealingStatus, sealingWarning } from '../../lib/sealing-status';

/** Cada cuánto se vuelve a consultar el estado (el certificado se cambia en el servidor, no en la tablet). */
const REFRESH_MS = 5 * 60 * 1000;

/**
 * SEC-9: aviso fijo en el panel de IT mientras el motor selle con el certificado autofirmado de pruebas, o
 * mientras haya documentos del departamento sellados así. No se puede cerrar: desaparece al resolverse.
 */
export function TestCertificateBanner() {
  const [warning, setWarning] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = () => {
      // 207 (degradado) también es una respuesta correcta; un 401/403 (sin sesión de IT) no muestra nada
      api.get('/api/health/details')
        .then(res => { if (active) setWarning(sealingWarning(parseSealingStatus(res.data))); })
        .catch(() => { /* sin acceso al detalle: no hay aviso que mostrar */ });
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => { active = false; clearInterval(timer); };
  }, []);

  if (!warning) return null;
  return (
    <div role="alert" className="bg-red-600 text-white px-4 py-2 flex items-center justify-center gap-2 text-sm font-semibold z-40">
      <ShieldAlert size={16} className="shrink-0" />
      <span>{warning}</span>
    </div>
  );
}
