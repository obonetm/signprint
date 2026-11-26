import React, { useState } from 'react';
import { KeyRound, Loader2, ShieldAlert } from 'lucide-react';
import { apiErrorMessage } from '../../lib/api-error';

interface ForcedSecretChangeProps {
  /** 'pin': solo dígitos (profesionales); 'password': contraseña (departamento, SuperAdmin) */
  kind: 'pin' | 'password';
  title: string;
  subtitle: string;
  /** Regla que se muestra bajo el campo nuevo */
  rule: string;
  /** Valida el secreto nuevo en el cliente; devuelve el mensaje de error o null */
  validate: (value: string) => string | null;
  /** Si ya se conoce el secreto actual (acaba de escribirse en el login), no se vuelve a pedir */
  currentSecret?: string;
  onSubmit: (currentSecret: string, newSecret: string) => Promise<void>;
  onCancel: () => void;
  cancelLabel?: string;
}

/**
 * Pantalla de cambio obligatorio del secreto inicial (H-1). Mientras no se complete, el servidor
 * rechaza cualquier otra acción con 403 MUST_CHANGE_SECRET; solo se puede cambiar o salir.
 */
export const ForcedSecretChange: React.FC<ForcedSecretChangeProps> = ({
  kind, title, subtitle, rule, validate, currentSecret, onSubmit, onCancel, cancelLabel = 'Cerrar sesión',
}) => {
  const [current, setCurrent] = useState(currentSecret ?? '');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const inputMode = kind === 'pin' ? 'numeric' : undefined;
  const label = kind === 'pin' ? 'PIN' : 'contraseña';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const invalid = validate(next);
    if (invalid) return setError(invalid);
    if (next !== confirm) return setError(`La confirmación no coincide con la ${label} nueva.`);
    if (next === current) return setError(`La ${label} nueva debe ser distinta de la actual.`);

    setError(null);
    setSaving(true);
    try {
      await onSubmit(current, next);
    } catch (err: unknown) {
      setError(apiErrorMessage(err, 'No se pudo cambiar. Inténtelo de nuevo.'));
    } finally {
      setSaving(false);
    }
  };

  const field = 'w-full px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md text-sm text-text-primary dark:text-white focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/12 transition-colors';

  return (
    <div className="min-h-screen bg-canvas dark:bg-surface-dark flex flex-col items-center justify-center p-4">
      <form onSubmit={handleSubmit} className="w-full max-w-md bg-surface-card dark:bg-surface-dark-elevated border border-hairline dark:border-hairline/20 rounded-xl p-8 sm:p-10">
        <div className="flex flex-col items-center text-center mb-6">
          <div className="w-14 h-14 rounded-xl bg-brand-500/10 text-brand-500 flex items-center justify-center mb-4">
            <KeyRound size={28} />
          </div>
          <h1 className="text-2xl font-semibold text-text-primary dark:text-white">{title}</h1>
          <p className="mt-2 text-sm text-text-secondary">{subtitle}</p>
        </div>

        {error && (
          <div role="alert" className="bg-status-error/10 border border-status-error/30 rounded-xl p-4 mb-6 flex items-start gap-3">
            <ShieldAlert className="w-5 h-5 text-status-error shrink-0 mt-0.5" />
            <p className="text-status-error text-sm font-medium">{error}</p>
          </div>
        )}

        <div className="space-y-4">
          {currentSecret === undefined && (
            <label className="block">
              <span className="block text-sm font-semibold text-text-primary dark:text-white mb-2">{kind === 'pin' ? 'PIN actual' : 'Contraseña actual'}</span>
              <input type="password" inputMode={inputMode} autoComplete="current-password" value={current} onChange={e => setCurrent(e.target.value)} className={field} required />
            </label>
          )}
          <label className="block">
            <span className="block text-sm font-semibold text-text-primary dark:text-white mb-2">{kind === 'pin' ? 'PIN nuevo' : 'Contraseña nueva'}</span>
            <input type="password" inputMode={inputMode} autoComplete="new-password" value={next} onChange={e => setNext(e.target.value)} className={field} required />
            <span className="block text-xs text-text-neutral mt-1">{rule}</span>
          </label>
          <label className="block">
            <span className="block text-sm font-semibold text-text-primary dark:text-white mb-2">Repita {kind === 'pin' ? 'el PIN nuevo' : 'la contraseña nueva'}</span>
            <input type="password" inputMode={inputMode} autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} className={field} required />
          </label>
        </div>

        <button type="submit" disabled={saving} className="w-full mt-8 bg-brand-500 hover:bg-brand-600 text-white font-semibold py-3 px-6 rounded-full transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed">
          {saving ? <><Loader2 className="w-5 h-5 animate-spin" /> Guardando...</> : `Cambiar ${label}`}
        </button>
        <button type="button" onClick={onCancel} className="w-full mt-3 text-sm text-text-neutral hover:text-text-primary transition-colors py-2">
          {cancelLabel}
        </button>
      </form>
    </div>
  );
};
