import { useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import api from '../../lib/api';
import { parseServerCertificates, serverCertificatesWarning, type ServerCertificatesStatus } from '../../lib/server-certificates-status';

/** Cada cuánto se vuelve a consultar (los certificados se cambian en el servidor, no en la tablet). */
const REFRESH_MS = 30 * 60 * 1000;

/**
 * T-06.5: aviso en el panel de IT cuando el certificado TLS del servidor o el de la CA de agentes caducan en menos de
 * 30 días (ámbar) o en 7 o menos, ya caducaron, no se pueden leer o el TLS es autofirmado (rojo). No se puede cerrar:
 * desaparece al renovar el certificado.
 */
export function ServerCertificatesBanner() {
  const [status, setStatus] = useState<ServerCertificatesStatus | null>(null);
  const warning = serverCertificatesWarning(status);

  useEffect(() => {
    let active = true;
    const load = () => {
      api.get('/api/health/details')
        .then(res => { if (active) setStatus(parseServerCertificates(res.data)); })
        .catch(() => { /* sin acceso al detalle (no es IT): no hay aviso */ });
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => { active = false; clearInterval(timer); };
  }, []);

  if (!warning) return null;
  const color = warning.severity === 'critical' ? 'bg-red-600' : 'bg-amber-500';
  return (
    <div role="alert" className={`${color} text-white px-4 py-2 flex items-start justify-center gap-2 text-sm font-semibold z-40`}>
      <ShieldAlert size={16} className="shrink-0 mt-0.5" />
      <div className="flex flex-col">
        {warning.messages.map(m => <span key={m}>{m}</span>)}
      </div>
    </div>
  );
}
