import { useCallback, useEffect, useState } from 'react';
import { ShieldCheck, ShieldAlert } from 'lucide-react';
import api from '../../lib/api';
import { apiErrorMessage } from '../../lib/api-error';
import { notify } from '../../lib/notify';

interface KeyRow {
  keyId: string;
  label: string | null;
  status: string;
  createdAt: string | null;
  retiredAt: string | null;
}

interface CustodyStatus {
  custody: 'escrow' | 'server' | 'none';
  active: KeyRow | null;
  history: KeyRow[];
  serverKey: { keyId: string; privateKeyOnServer: boolean } | null;
  graceHours: number;
}

const formatDate = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '—');

/**
 * A5 · Custodia de la clave biométrica del departamento. IT importa aquí la clave PÚBLICA generada con
 * tools/biometric-escrow; la privada queda repartida entre los custodios y el servidor no puede descifrar.
 */
export function BiometricCustodySettings() {
  const [status, setStatus] = useState<CustodyStatus | null>(null);
  const [pem, setPem] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api.get<CustodyStatus>('/api/settings/biometric-key')
      .then(res => setStatus(res.data))
      .catch(() => setStatus(null));
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleImport = async () => {
    if (!window.confirm(
      `La nueva clave sustituirá a la vigente. Las tablets cifrarán con ella a partir de su próximo inicio de sesión; ` +
      `las firmas pendientes sin conexión cifradas con la anterior se aceptan durante ${status?.graceHours ?? 72} horas. ¿Continuar?`
    )) return;
    setBusy(true);
    try {
      const { data } = await api.post<{ keyId: string }>('/api/settings/biometric-key', { publicKeyPem: pem, label });
      notify.success(`Clave de custodia ${data.keyId} activada`);
      setPem('');
      setLabel('');
      load();
    } catch (err) {
      notify.error(apiErrorMessage(err, 'No se pudo importar la clave.'));
    } finally {
      setBusy(false);
    }
  };

  const inCustody = status?.custody === 'escrow';

  return (
    <div className="bg-surface-card dark:bg-surface-dark-elevated rounded-xl border border-hairline dark:border-hairline/30 p-8 md:p-10">
      <div className="max-w-4xl">
        <div className="flex items-center gap-4 mb-6">
          <div className={`w-12 h-12 rounded-full flex items-center justify-center ${inCustody ? 'bg-emerald-100 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-400' : 'bg-amber-100 text-amber-600 dark:bg-amber-900/30 dark:text-amber-400'}`}>
            {inCustody ? <ShieldCheck size={24} /> : <ShieldAlert size={24} />}
          </div>
          <div>
            <h3 className="text-xl font-semibold text-ink dark:text-white">Custodia de la clave biométrica</h3>
            <p className="text-sm text-text-secondary">
              {status === null && 'No se pudo consultar el estado.'}
              {status?.custody === 'escrow' && 'Los datos biométricos se cifran con la clave de custodia: el servidor no puede descifrarlos.'}
              {status?.custody === 'server' && 'Se usa la clave del servidor: quien administre el servidor podría descifrar la biometría. Importe una clave de custodia.'}
              {status?.custody === 'none' && 'No hay clave: no se pueden guardar datos biométricos de las firmas. Importe una clave de custodia.'}
            </p>
          </div>
        </div>

        {status?.active && (
          <p className="text-sm mb-2 text-text-primary dark:text-white">
            Vigente: <code>{status.active.keyId}</code>{status.active.label ? ` · ${status.active.label}` : ''} · desde {formatDate(status.active.createdAt)}
          </p>
        )}
        {status?.serverKey?.privateKeyOnServer && (
          <p className="text-sm mb-4 text-amber-600">
            La clave privada del servidor sigue en el equipo. Siga el procedimiento «Custodia de la clave biométrica» de la guía de IT para repartirla y retirarla.
          </p>
        )}

        <div className="space-y-3 mt-6">
          <label className="block text-sm font-semibold text-text-primary dark:text-white" htmlFor="biometric-public-key">
            Clave pública de custodia (public.pem de la herramienta del custodio)
          </label>
          <textarea
            id="biometric-public-key"
            value={pem}
            onChange={e => setPem(e.target.value)}
            rows={6}
            spellCheck={false}
            placeholder={'-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----'}
            className="w-full px-4 py-3 font-mono text-xs bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md outline-none text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500"
          />
          <input
            type="text"
            value={label}
            onChange={e => setLabel(e.target.value)}
            maxLength={100}
            placeholder="Nombre de la clave (p. ej. Cirugía 2026)"
            className="w-full px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md outline-none text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500"
          />
          <button
            onClick={() => { void handleImport(); }}
            disabled={busy || !pem.includes('BEGIN PUBLIC KEY')}
            className="px-5 py-3 rounded-md bg-brand-500 text-white font-semibold hover:opacity-90 disabled:opacity-50 transition"
          >
            Activar clave de custodia
          </button>
        </div>

        {status && status.history.length > 0 && (
          <table className="w-full text-xs mt-8">
            <thead>
              <tr className="text-left text-text-secondary"><th className="py-1">Clave</th><th>Nombre</th><th>Estado</th><th>Activada</th><th>Retirada</th></tr>
            </thead>
            <tbody>
              {status.history.map(k => (
                <tr key={`${k.keyId}-${k.createdAt}`} className="border-t border-hairline dark:border-hairline/20">
                  <td className="py-1 font-mono">{k.keyId}</td>
                  <td>{k.label ?? '—'}</td>
                  <td>{k.status === 'ACTIVE' ? 'Vigente' : 'Retirada'}</td>
                  <td>{formatDate(k.createdAt)}</td>
                  <td>{formatDate(k.retiredAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
