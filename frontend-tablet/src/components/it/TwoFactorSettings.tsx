import { useCallback, useEffect, useState } from 'react';
import { apiErrorMessage } from '../../lib/api-error';
import { ShieldCheck } from 'lucide-react';
import api from '../../lib/api';
import { notify } from '../../lib/notify';

/**
 * E2 · Verificación en dos pasos (TOTP) de la propia cuenta de IT o de SuperAdmin.
 * Alta: se muestra la clave (y el enlace otpauth://) para la app de autenticación, se confirma con un
 * código y se entregan 10 códigos de respaldo de un solo uso.
 */

interface Status { enabled: boolean; enabledAt: string | null; backupCodesLeft: number; required: boolean }
const input = 'px-3 py-2 rounded-md border border-hairline bg-surface-bg text-sm';
const btn = 'px-4 py-2 rounded-md bg-brand-500 text-white text-sm font-semibold hover:opacity-90 disabled:opacity-50';

/** Lo que cambia entre cuentas: rutas, secreto que confirma la baja y si se pueden regenerar los códigos. */
const ACCOUNTS = {
  it: {
    base: '/api/users/me/totp', secretField: 'pin', secretLabel: 'PIN', numericSecret: true, canRegenerate: true,
    recommended: 'Recomendada para IT: además del PIN, al iniciar sesión se pide un código de su app de autenticación.',
  },
  superadmin: {
    // El servidor de SuperAdmin no tiene ruta para regenerar los códigos de respaldo
    base: '/api/superadmin/me/totp', secretField: 'password', secretLabel: 'Contraseña', numericSecret: false, canRegenerate: false,
    recommended: 'Recomendada: además de la contraseña, al iniciar sesión se pide un código de su app de autenticación.',
  },
} as const;
export type TwoFactorAccount = keyof typeof ACCOUNTS;

export function TwoFactorSettings({ account = 'it' }: { account?: TwoFactorAccount } = {}) {
  const cfg = ACCOUNTS[account];
  const [status, setStatus] = useState<Status | null>(null);
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [code, setCode] = useState('');
  const [pin, setPin] = useState(''); // PIN (IT) o contraseña (SuperAdmin)
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api.get<Status>(cfg.base).then(r => setStatus(r.data)).catch(() => setStatus(null));
  }, [cfg.base]);
  useEffect(load, [load]);

  const run = async (fn: () => Promise<void>, fallback: string) => {
    setBusy(true);
    try { await fn(); } catch (err) { notify.error(apiErrorMessage(err, fallback)); } finally { setBusy(false); }
  };

  const start = () => run(async () => {
    const { data } = await api.post<{ secret: string; otpauthUrl: string }>(`${cfg.base}/setup`);
    setSetup(data); setCode(''); setBackupCodes(null);
  }, 'No se pudo iniciar la configuración');

  const enable = () => run(async () => {
    const { data } = await api.post<{ backupCodes: string[] }>(`${cfg.base}/enable`, { code: code.trim() });
    setBackupCodes(data.backupCodes); setSetup(null); setCode(''); load();
  }, 'El código no es correcto');

  const disable = () => run(async () => {
    await api.post(`${cfg.base}/disable`, { [cfg.secretField]: pin, code: code.trim() });
    setPin(''); setCode(''); setBackupCodes(null); load();
    notify.success('Verificación en dos pasos desactivada');
  }, 'No se pudo desactivar');

  const regenerate = () => run(async () => {
    const { data } = await api.post<{ backupCodes: string[] }>(`${cfg.base}/backup-codes`, { [cfg.secretField]: pin, code: code.trim() });
    setBackupCodes(data.backupCodes); setPin(''); setCode(''); load();
  }, 'No se pudieron generar los códigos');

  if (!status) return null;
  const grouped = setup?.secret.replace(/(.{4})/g, '$1 ').trim();

  return (
    <div className="bg-surface-card rounded-xl border border-hairline p-8 md:p-10 mt-6">
      <div className="max-w-3xl space-y-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center"><ShieldCheck size={24} /></div>
          <div>
            <h3 className="text-xl font-semibold text-ink">Verificación en dos pasos</h3>
            <p className="text-sm text-text-secondary">
              {status.enabled
                ? `Activada. Le quedan ${status.backupCodesLeft} códigos de respaldo.`
                : status.required
                  ? 'Obligatoria en esta instalación: actívela para poder seguir administrando.'
                  : cfg.recommended}
            </p>
          </div>
        </div>

        {backupCodes && (
          <div className="p-4 rounded-md border border-status-warning/40 bg-status-warning/5">
            <p className="text-sm font-semibold mb-2">Códigos de respaldo (un solo uso). Guárdelos ahora en un lugar seguro: no se volverán a mostrar.</p>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 font-mono text-sm">{backupCodes.map(c => <span key={c}>{c}</span>)}</div>
          </div>
        )}

        {!status.enabled && !setup && <button className={btn} disabled={busy} onClick={() => { void start(); }}>Configurar</button>}

        {setup && (
          <div className="space-y-3 text-sm">
            <p>1. En su app de autenticación (Microsoft o Google Authenticator, FreeOTP…) añada una cuenta con esta clave, o abra el enlace desde el móvil:</p>
            <code className="block break-all px-3 py-2 bg-surface-bg rounded-md text-base tracking-wider">{grouped}</code>
            <a className="underline break-all" href={setup.otpauthUrl}>{setup.otpauthUrl}</a>
            <p>2. Escriba el código de 6 dígitos que muestra la app:</p>
            <div className="flex gap-2">
              <input id="totp-enable-code" className={`${input} w-36 tracking-widest`} inputMode="numeric" maxLength={6} value={code} onChange={e => setCode(e.target.value)} />
              <button className={btn} disabled={busy || !/^\d{6}$/.test(code.trim())} onClick={() => { void enable(); }}>Activar</button>
            </div>
          </div>
        )}

        {status.enabled && (
          <div className="flex flex-wrap items-end gap-2 text-sm">
            <label className="flex flex-col gap-1">{cfg.secretLabel}<input type="password" inputMode={cfg.numericSecret ? 'numeric' : undefined} className={`${input} ${cfg.numericSecret ? 'w-28' : 'w-48'}`} value={pin} onChange={e => setPin(e.target.value)} /></label>
            <label className="flex flex-col gap-1">Código actual<input className={`${input} w-36`} maxLength={9} value={code} onChange={e => setCode(e.target.value)} /></label>
            {cfg.canRegenerate && (
              <button className={btn} disabled={busy || !pin || !code.trim()} onClick={() => { void regenerate(); }}>Nuevos códigos de respaldo</button>
            )}
            {!status.required && (
              <button className="px-4 py-2 rounded-md border border-red-300 text-red-700 text-sm font-semibold disabled:opacity-50" disabled={busy || !pin || !code.trim()} onClick={() => { void disable(); }}>Desactivar</button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
