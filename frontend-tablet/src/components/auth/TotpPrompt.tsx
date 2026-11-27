import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';

/** E2 · Código de la app de autenticación (o de respaldo) en el login de IT y SuperAdmin. */
export function TotpPrompt({ error, busy, onSubmit, onCancel }: { error?: string; busy?: boolean; onSubmit: (code: string) => void; onCancel: () => void }) {
  const [code, setCode] = useState('');
  const valid = /^\d{6}$/.test(code.trim()) || /^[a-z0-9]{4}-?[a-z0-9]{4}$/i.test(code.trim());
  return (
    <div className="fixed inset-0 z-[99] bg-black/60 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="totp-title">
      <form
        className="bg-white dark:bg-surface-dark-elevated rounded-xl p-6 max-w-sm w-full space-y-4"
        onSubmit={e => { e.preventDefault(); if (valid && !busy) onSubmit(code.trim()); }}
      >
        <div className="flex items-center gap-2">
          <ShieldCheck size={22} className="text-brand-500" />
          <h3 id="totp-title" className="text-lg font-bold text-ink dark:text-white">Verificación en dos pasos</h3>
        </div>
        <p className="text-sm text-text-secondary dark:text-text-neutral">
          Introduzca el código de 6 dígitos de su app de autenticación, o uno de sus códigos de respaldo.
        </p>
        <input
          id="totp-code" autoFocus autoComplete="one-time-code" inputMode="text" maxLength={9} value={code}
          onChange={e => setCode(e.target.value)}
          className="w-full text-center tracking-widest text-2xl p-3 rounded-lg border border-hairline dark:border-hairline/30 bg-surface-soft dark:bg-surface-dark"
        />
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onCancel} className="px-4 py-2 rounded-lg text-sm border border-hairline">Cancelar</button>
          <button id="btn-totp-submit" type="submit" disabled={!valid || busy} className="px-4 py-2 rounded-lg text-sm font-semibold bg-brand-500 text-white disabled:opacity-50">Verificar</button>
        </div>
      </form>
    </div>
  );
}
