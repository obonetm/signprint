import { useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import api from '../../lib/api';
import { canAcknowledge, parseSealingStatus, sealingWarning, type SealingStatus } from '../../lib/sealing-status';
import { notify } from '../../lib/notify';
import { apiErrorMessage } from '../../lib/api-error';

/** Cada cuánto se vuelve a consultar el estado (el certificado se cambia en el servidor, no en la tablet). */
const REFRESH_MS = 5 * 60 * 1000;

/**
 * SEC-9: aviso fijo en el panel de IT mientras el motor selle con el certificado autofirmado de pruebas (no se
 * puede cerrar: desaparece al configurar un certificado real), o mientras haya documentos del departamento
 * sellados así sin revisar: IT puede darlos por revisados, queda en la auditoría y el aviso vuelve si se sella
 * otro documento así.
 */
export function TestCertificateBanner() {
  const [status, setStatus] = useState<SealingStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const warning = sealingWarning(status);

  useEffect(() => {
    let active = true;
    const load = () => {
      // 207 (degradado) también es una respuesta correcta; un 401/403 (sin sesión de IT) no muestra nada
      api.get('/api/health/details')
        .then(res => { if (active) setStatus(parseSealingStatus(res.data)); })
        .catch(() => { /* sin acceso al detalle: no hay aviso que mostrar */ });
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => { active = false; clearInterval(timer); };
  }, []);

  const acknowledge = async () => {
    if (!window.confirm('¿Da por revisados los documentos sellados con el certificado de pruebas? Quedará registrado en la auditoría.')) return;
    setBusy(true);
    try {
      const { data } = await api.post('/api/health/test-certificate/ack');
      setStatus(parseSealingStatus(data));
      notify.success('Aviso marcado como revisado');
    } catch (err: unknown) {
      notify.error(apiErrorMessage(err, 'No se pudo marcar el aviso como revisado.'));
    } finally {
      setBusy(false);
    }
  };

  if (!warning) return null;
  return (
    <div role="alert" className="bg-red-600 text-white px-4 py-2 flex items-center justify-center gap-2 text-sm font-semibold z-40">
      <ShieldAlert size={16} className="shrink-0" />
      <span>{warning}</span>
      {canAcknowledge(status) && (
        <button
          type="button"
          onClick={() => void acknowledge()}
          disabled={busy}
          className="ml-2 shrink-0 rounded-md bg-white/15 hover:bg-white/25 px-3 py-1 text-xs font-semibold disabled:opacity-50"
        >
          Marcar como revisado
        </button>
      )}
    </div>
  );
}
