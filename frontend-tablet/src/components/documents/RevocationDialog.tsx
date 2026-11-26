import { useState } from 'react';
import { FileX2, Loader2 } from 'lucide-react';
import api from '../../lib/api';
import { notify } from '../../lib/notify';
import { apiErrorMessage } from '../../lib/api-error';
import { normalizeCsv } from '../../lib/verification';

interface RevocationDialogProps {
  /** Documento concreto (listado de firmados). Sin él, se pide el CSV de la copia del paciente. */
  documentId?: string;
  documentName?: string;
  onClose: () => void;
  onCreated?: () => void;
}

/**
 * B5 · Revocación del consentimiento (Ley 41/2002, art. 8.5). Genera el documento «Revocación del
 * consentimiento», que entra en la bandeja para que el paciente lo firme; el documento original no cambia.
 */
export function RevocationDialog({ documentId, documentName, onClose, onCreated }: RevocationDialogProps) {
  const [csv, setCsv] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const byCsv = !documentId;
  const normalized = byCsv ? normalizeCsv(csv) : null;

  const submit = async () => {
    if (byCsv && !normalized) {
      setError('El código tiene 16 caracteres (XXXX-XXXX-XXXX-XXXX). Está en el pie de cada página de la copia del paciente.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await api.post<{ message: string }>('/api/documents/revocations', byCsv ? { csv: normalized } : { documentId });
      notify.success(res.data.message);
      onCreated?.();
      onClose();
    } catch (err: unknown) {
      setError(apiErrorMessage(err, 'No se pudo crear la revocación.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[90] bg-black/60 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="revocation-title">
      <div className="bg-white dark:bg-surface-dark-elevated rounded-xl p-6 max-w-md w-full space-y-4">
        <div className="flex items-center gap-2">
          <FileX2 size={20} className="text-amber-600 shrink-0"/>
          <h3 id="revocation-title" className="text-lg font-bold text-ink dark:text-white">Revocar un consentimiento</h3>
        </div>
        <p className="text-sm text-text-secondary dark:text-text-neutral">
          El paciente puede revocar por escrito su consentimiento en cualquier momento. Se generará el documento
          «Revocación del consentimiento», que aparecerá en la bandeja para que lo firme. El documento original no se modifica:
          cuando se firme la revocación, su verificación indicará «revocado».
        </p>
        {byCsv ? (
          <div>
            <label htmlFor="revocation-csv" className="block text-sm font-medium mb-1">Código seguro de verificación del documento</label>
            <input id="revocation-csv" value={csv} onChange={e => setCsv(e.target.value)} placeholder="XXXX-XXXX-XXXX-XXXX" autoComplete="off" spellCheck={false}
              className="w-full px-3 py-2 rounded-lg border border-hairline bg-surface-soft font-mono tracking-wider uppercase outline-none focus:ring-2 focus:ring-blue-500"/>
            <p className="text-xs text-text-neutral mt-1">Está en el pie de cada página de la copia del paciente, junto al código QR.</p>
          </div>
        ) : (
          <p className="text-sm font-semibold text-ink dark:text-white break-all">{documentName}</p>
        )}
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 rounded-lg text-sm font-medium border border-hairline text-text-secondary">Cancelar</button>
          <button id="btn-create-revocation" onClick={() => { void submit(); }} disabled={busy || (byCsv && !csv.trim())}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold bg-amber-600 text-white disabled:opacity-50">
            {busy && <Loader2 size={14} className="animate-spin"/>} Generar la revocación
          </button>
        </div>
      </div>
    </div>
  );
}
