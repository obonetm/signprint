import { useEffect, useState } from 'react';
import { KeyRound, Copy, Check } from 'lucide-react';
import api from '../../lib/api';
import { notify } from '../../lib/notify';

/**
 * Clave del agente de ingesta (windows-agent) del departamento. Se muestra una sola vez al generarla;
 * el servidor solo guarda su hash. Generar una nueva invalida la anterior.
 */
export function AgentKeySettings() {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get<{ configured: boolean }>('/api/settings/agent-key')
      .then(res => setConfigured(res.data.configured))
      .catch(() => setConfigured(null));
  }, []);

  const handleGenerate = async () => {
    if (configured && !window.confirm('Ya existe una clave. Generar una nueva desactiva la anterior y los agentes instalados dejarán de enviar documentos hasta que se actualicen. ¿Continuar?')) {
      return;
    }
    setBusy(true);
    try {
      const { data } = await api.post<{ agentKey: string }>('/api/settings/agent-key');
      setNewKey(data.agentKey);
      setConfigured(true);
      setCopied(false);
    } catch (err) {
      console.error('Error generando la clave del agente:', err);
      notify.error('No se pudo generar la clave del agente');
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!newKey) return;
    try {
      await navigator.clipboard.writeText(newKey);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="bg-surface-card dark:bg-surface-dark-elevated rounded-xl border border-hairline dark:border-hairline/30 p-8 md:p-10">
      <div className="max-w-4xl">
        <div className="flex items-center gap-4 mb-6">
          <div className="w-12 h-12 rounded-full bg-amber-100 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400 flex items-center justify-center">
            <KeyRound size={24} />
          </div>
          <div>
            <h3 className="text-xl font-semibold text-ink dark:text-white">Clave del agente de impresión</h3>
            <p className="text-sm text-text-secondary">
              Cada departamento tiene su propia clave. Configúrela en los PC clínicos como variable de entorno <code>AGENT_KEY</code>.
              {configured === false && ' Aún no hay ninguna: los agentes no podrán enviar documentos.'}
            </p>
          </div>
        </div>

        {newKey && (
          <div className="mb-6 p-4 rounded-md border border-status-warning/40 bg-status-warning/5">
            <p className="text-sm font-semibold mb-2">Copie la clave ahora: no se volverá a mostrar.</p>
            <div className="flex items-center gap-2">
              <code className="flex-1 break-all text-sm px-3 py-2 bg-surface-bg dark:bg-surface-dark rounded-md">{newKey}</code>
              <button onClick={handleCopy} className="p-2 rounded-md border border-hairline hover:bg-surface-strong" title="Copiar">
                {copied ? <Check size={18} /> : <Copy size={18} />}
              </button>
            </div>
          </div>
        )}

        <button
          onClick={handleGenerate}
          disabled={busy}
          className="px-5 py-3 rounded-md bg-brand-500 text-white font-semibold hover:opacity-90 disabled:opacity-50 transition"
        >
          {configured ? 'Generar nueva clave' : 'Generar clave'}
        </button>
      </div>
    </div>
  );
}
