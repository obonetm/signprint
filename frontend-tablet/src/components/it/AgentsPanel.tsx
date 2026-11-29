import { useCallback, useEffect, useState } from 'react';
import { Monitor, Copy, Check, AlertTriangle } from 'lucide-react';
import api from '../../lib/api';
import { notify } from '../../lib/notify';

export interface AgentRow {
  id: string;
  hostname: string;
  status: 'ACTIVE' | 'REVOKED';
  agentVersion: string | null;
  lastSeenAt: string | null;
  createdAt: string;
  certNotAfter: string;
  revokedAt: string | null;
  /** Más de 24 h sin conectar */
  offline: boolean;
  /** Más de 24 h sin conectar y ahora es horario laboral */
  alert: boolean;
}

const formatDate = (iso: string | null): string => (iso ? new Date(iso).toLocaleString('es-ES') : 'Nunca');

/**
 * Agentes Windows del departamento (T-05.6): estado, última conexión y versión, código de registro de un solo uso
 * (15 min) y revocación. La alerta avisa de los que llevan más de 24 h sin conectar en horario laboral.
 */
export function AgentsPanel() {
  const [agents, setAgents] = useState<AgentRow[] | null>(null);
  const [code, setCode] = useState<{ value: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api.get<AgentRow[]>('/api/settings/agents')
      .then(res => setAgents(res.data))
      .catch(() => { setAgents([]); notify.error('No se pudo cargar la lista de agentes'); });
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleGenerateCode = async () => {
    setBusy(true);
    try {
      const { data } = await api.post<{ code: string; expiresAt: string }>('/api/v1/agents/enrollment-codes');
      setCode({ value: data.code, expiresAt: data.expiresAt });
      setCopied(false);
    } catch {
      notify.error('No se pudo generar el código de registro');
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code.value);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const handleRevoke = async (agent: AgentRow) => {
    if (!window.confirm(`¿Revocar el agente ${agent.hostname}? Dejará de poder enviar documentos de inmediato y habrá que registrarlo de nuevo con un código.`)) return;
    try {
      await api.post(`/api/settings/agents/${agent.id}/revoke`);
      notify.success(`Agente ${agent.hostname} revocado`);
      load();
    } catch {
      notify.error('No se pudo revocar el agente');
    }
  };

  const alerts = (agents ?? []).filter(a => a.alert);

  return (
    <div className="bg-surface-card rounded-xl border border-hairline p-8 md:p-10">
      <div className="max-w-4xl">
        <div className="flex items-center gap-4 mb-6">
          <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center">
            <Monitor size={24} />
          </div>
          <div>
            <h3 className="text-xl font-semibold text-ink">Agentes de impresión</h3>
            <p className="text-sm text-text-secondary">
              Cada PC se registra con un código de un solo uso (15 minutos) y recibe su propio certificado, que puede revocar aquí sin afectar al resto.
            </p>
          </div>
        </div>

        {alerts.length > 0 && (
          <div role="alert" className="mb-6 p-4 rounded-md border border-status-warning/40 bg-status-warning/5 flex gap-3">
            <AlertTriangle size={20} className="shrink-0" />
            <p className="text-sm">
              Sin conexión desde hace más de 24 horas: <strong>{alerts.map(a => a.hostname).join(', ')}</strong>.
              Compruebe que el equipo está encendido y que el servicio del agente funciona.
            </p>
          </div>
        )}

        {code && (
          <div className="mb-6 p-4 rounded-md border border-status-warning/40 bg-status-warning/5">
            <p className="text-sm font-semibold mb-2">
              Código de registro (caduca a las {new Date(code.expiresAt).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}, un solo uso). No se volverá a mostrar.
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 text-lg tracking-widest px-3 py-2 bg-surface-bg rounded-md">{code.value}</code>
              <button onClick={handleCopy} className="p-2 rounded-md border border-hairline hover:bg-surface-strong" title="Copiar">
                {copied ? <Check size={18} /> : <Copy size={18} />}
              </button>
            </div>
          </div>
        )}

        <button
          onClick={handleGenerateCode}
          disabled={busy}
          className="mb-6 px-5 py-3 rounded-md bg-brand-500 text-white font-semibold hover:opacity-90 disabled:opacity-50 transition"
        >
          Generar código de registro
        </button>

        {agents === null && <p className="text-sm text-text-secondary">Cargando…</p>}
        {agents !== null && agents.length === 0 && (
          <p className="text-sm text-text-secondary">Aún no hay agentes registrados con certificado.</p>
        )}
        {agents !== null && agents.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead>
                <tr className="text-text-secondary border-b border-hairline">
                  <th className="py-2 pr-4 font-medium">Equipo</th>
                  <th className="py-2 pr-4 font-medium">Estado</th>
                  <th className="py-2 pr-4 font-medium">Última conexión</th>
                  <th className="py-2 pr-4 font-medium">Versión</th>
                  <th className="py-2 font-medium"><span className="sr-only">Acciones</span></th>
                </tr>
              </thead>
              <tbody>
                {agents.map(a => (
                  <tr key={a.id} className="border-b border-hairline">
                    <td className="py-3 pr-4 font-medium text-ink">{a.hostname}</td>
                    <td className="py-3 pr-4">
                      {a.status === 'REVOKED' ? 'Revocado' : a.offline ? 'Sin conexión (+24 h)' : 'Activo'}
                    </td>
                    <td className="py-3 pr-4">{formatDate(a.lastSeenAt)}</td>
                    <td className="py-3 pr-4">{a.agentVersion ?? '—'}</td>
                    <td className="py-3 text-right">
                      {a.status === 'ACTIVE' && (
                        <button
                          onClick={() => handleRevoke(a)}
                          className="px-3 py-2 rounded-md border border-hairline hover:bg-surface-strong"
                          aria-label={`Revocar ${a.hostname}`}
                        >
                          Revocar
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
