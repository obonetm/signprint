import React, { useEffect, useState } from 'react';
import { KeyRound, Loader2 } from 'lucide-react';
import { publicApi } from '../../lib/api';
import { apiErrorMessage } from '../../lib/api-error';

/** Igual que backend/src/constants.ts */
const SUPERADMIN_PASSWORD_MIN_LENGTH = 12;
const TENANT_PASSWORD_MIN_LENGTH = 10;
const PIN_PATTERN = /^\d{4,8}$/;
const USERNAME_PATTERN = /^[A-Za-z0-9._-]{3,64}$/;

interface FirstRunSetupProps {
  /** Configuración terminada: ir al acceso global con el SuperAdmin recién creado. */
  onDone: () => void;
}

type Status = 'loading' | 'available' | 'unavailable' | 'done';

const inputClass =
  'appearance-none block w-full px-3 py-3 border border-brand-200 rounded-xl shadow-sm placeholder-text-muted focus:outline-none focus:ring-brand-500 focus:border-brand-500 transition-shadow bg-surface-subtle';

/**
 * T-09.1: configuración inicial de la instalación. Pide el token de `secrets/first_run_token` y crea el SuperAdmin,
 * la contraseña del departamento por defecto y el PIN del perfil IT. Ningún valor se guarda en el navegador.
 */
export const FirstRunSetup: React.FC<FirstRunSetupProps> = ({ onDone }) => {
  const [status, setStatus] = useState<Status>('loading');
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [form, setForm] = useState({ token: '', username: '', password: '', passwordRepeat: '', tenantPassword: '', itPin: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    publicApi.get('/api/setup')
      .then(({ data }) => { if (!cancelled) { setExpiresAt(typeof data?.expiresAt === 'string' ? data.expiresAt : null); setStatus('available'); } })
      .catch(() => { if (!cancelled) setStatus('unavailable'); });
    return () => { cancelled = true; };
  }, []);

  const set = (field: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm(f => ({ ...f, [field]: e.target.value }));

  const validate = (): string | null => {
    if (!form.token.trim()) return 'Introduzca el token de configuración.';
    if (!USERNAME_PATTERN.test(form.username)) return 'El usuario debe tener de 3 a 64 caracteres: letras, números, punto, guion o guion bajo.';
    if (form.password.length < SUPERADMIN_PASSWORD_MIN_LENGTH) return `La contraseña del SuperAdmin debe tener al menos ${SUPERADMIN_PASSWORD_MIN_LENGTH} caracteres.`;
    if (form.password !== form.passwordRepeat) return 'Las dos contraseñas del SuperAdmin no coinciden.';
    if (form.tenantPassword.length < TENANT_PASSWORD_MIN_LENGTH) return `La contraseña del departamento debe tener al menos ${TENANT_PASSWORD_MIN_LENGTH} caracteres.`;
    if (form.tenantPassword === form.password) return 'La contraseña del departamento no puede ser la del SuperAdmin.';
    if (!PIN_PATTERN.test(form.itPin)) return 'El PIN del perfil IT debe tener entre 4 y 8 dígitos.';
    return null;
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const problem = validate();
    if (problem) { setError(problem); return; }
    setError(null);
    setBusy(true);
    try {
      await publicApi.post('/api/setup', {
        token: form.token.trim(), username: form.username, password: form.password, tenantPassword: form.tenantPassword, itPin: form.itPin,
      });
      setForm({ token: '', username: '', password: '', passwordRepeat: '', tenantPassword: '', itPin: '' });
      setStatus('done');
    } catch (err: unknown) {
      const httpStatus = (err as { response?: { status?: number } })?.response?.status;
      if (httpStatus === 404) { setStatus('unavailable'); return; }
      setError(apiErrorMessage(err, 'No se pudo completar la configuración.'));
    } finally {
      setBusy(false);
    }
  };

  const shell = (children: React.ReactNode) => (
    <div className="min-h-screen bg-brand-50 flex flex-col justify-center py-12 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <div className="flex flex-col items-center justify-center mb-8">
          <div className="w-16 h-16 rounded-xl bg-brand-500/10 text-brand-600 flex items-center justify-center mb-4">
            <KeyRound size={32} />
          </div>
          <h2 className="text-3xl font-bold text-center text-text-primary">Configuración inicial</h2>
        </div>
        <div className="bg-surface-base py-8 px-4 shadow-soft sm:rounded-2xl sm:px-10 border border-brand-100">{children}</div>
      </div>
    </div>
  );

  if (status === 'loading') return shell(<div className="flex justify-center"><Loader2 className="animate-spin" size={24} /></div>);

  if (status === 'unavailable') {
    return shell(
      <div className="space-y-4 text-sm text-text-secondary">
        <p>La configuración inicial no está disponible.</p>
        <p>O ya se hizo (use el acceso global con su usuario de SuperAdmin), o el token ha caducado: en el servidor, ejecute <code>./scripts/first-run-token.sh --renew</code> y vuelva a abrir esta página.</p>
        <button type="button" onClick={onDone} className="w-full py-3 px-4 rounded-xl text-sm font-semibold text-white bg-brand-500 hover:bg-brand-600">Ir al acceso global</button>
      </div>,
    );
  }

  if (status === 'done') {
    return shell(
      <div className="space-y-4 text-sm text-text-secondary">
        <p>Configuración completada. Ya puede entrar en el acceso global con el usuario de SuperAdmin que acaba de crear.</p>
        <button type="button" onClick={onDone} className="w-full py-3 px-4 rounded-xl text-sm font-semibold text-white bg-brand-500 hover:bg-brand-600">Ir al acceso global</button>
      </div>,
    );
  }

  return shell(
    <form className="space-y-5" onSubmit={submit} autoComplete="off">
      <p className="text-sm text-text-secondary">
        Introduzca el token del archivo <code>secrets/first_run_token</code> del servidor
        {expiresAt ? ` (válido hasta las ${new Date(expiresAt).toLocaleTimeString()})` : ''}. Esta página solo funciona una vez.
      </p>
      <label className="block text-sm font-medium text-text-secondary">Token de configuración
        <input type="password" required value={form.token} onChange={set('token')} className={`mt-1 ${inputClass}`} autoComplete="off" />
      </label>
      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold text-text-primary">SuperAdmin (administración global)</legend>
        <label className="block text-sm font-medium text-text-secondary">Usuario
          <input type="text" required value={form.username} onChange={set('username')} className={`mt-1 ${inputClass}`} autoComplete="off" />
        </label>
        <label className="block text-sm font-medium text-text-secondary">Contraseña (mínimo {SUPERADMIN_PASSWORD_MIN_LENGTH} caracteres)
          <input type="password" required value={form.password} onChange={set('password')} className={`mt-1 ${inputClass}`} autoComplete="new-password" />
        </label>
        <label className="block text-sm font-medium text-text-secondary">Repita la contraseña
          <input type="password" required value={form.passwordRepeat} onChange={set('passwordRepeat')} className={`mt-1 ${inputClass}`} autoComplete="new-password" />
        </label>
      </fieldset>
      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold text-text-primary">Departamento de IT</legend>
        <label className="block text-sm font-medium text-text-secondary">Contraseña del departamento (mínimo {TENANT_PASSWORD_MIN_LENGTH} caracteres)
          <input type="password" required value={form.tenantPassword} onChange={set('tenantPassword')} className={`mt-1 ${inputClass}`} autoComplete="new-password" />
        </label>
        <label className="block text-sm font-medium text-text-secondary">PIN del perfil IT (4 a 8 dígitos)
          <input type="password" inputMode="numeric" required value={form.itPin} onChange={set('itPin')} className={`mt-1 ${inputClass}`} autoComplete="new-password" />
        </label>
      </fieldset>
      {error && (
        <div className="rounded-lg bg-red-50 p-4 border border-red-100">
          <p className="text-sm text-red-600 font-medium text-center">{error}</p>
        </div>
      )}
      <button
        type="submit"
        disabled={busy}
        className="w-full flex justify-center py-3 px-4 rounded-xl text-sm font-semibold text-white bg-brand-500 hover:bg-brand-600 disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {busy ? <Loader2 className="animate-spin" size={20} /> : 'Completar configuración'}
      </button>
    </form>,
  );
};
