import { useCallback, useEffect, useState } from 'react';
import { UserCog, Plus, Loader2 } from 'lucide-react';
import api from '../../lib/api';
import { notify } from '../../lib/notify';
import { apiErrorMessage } from '../../lib/api-error';

/**
 * ADR-0018: cuentas SuperAdmin, una por técnico de informática y todas iguales. Cualquiera da de alta, desactiva y
 * restablece a las demás (nunca la propia: la suya se gestiona en «Seguridad»). La contraseña que se asigna aquí la
 * conoce quien la puso, así que el técnico tendrá que cambiarla al entrar.
 */

export interface SuperAdminAccount {
  id: string;
  username: string;
  name: string;
  isActive: boolean;
  mustChangeSecret: boolean;
  twoFactorEnabled: boolean;
  isSelf: boolean;
}

const MIN_PASSWORD = 12;
const input = 'px-3 py-2 rounded-md border border-hairline bg-surface-bg text-sm w-full';
const btn = 'px-3 py-1.5 rounded-md text-sm font-semibold border border-hairline hover:bg-surface-soft disabled:opacity-50';

export function SuperAdminAccountsView() {
  const [accounts, setAccounts] = useState<SuperAdminAccount[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [form, setForm] = useState({ username: '', name: '', password: '' });
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setLoadError('');
    api.get<SuperAdminAccount[]>('/api/superadmin/admins')
      .then(r => setAccounts(r.data))
      .catch((err: unknown) => setLoadError(apiErrorMessage(err, 'No se pudieron cargar las cuentas.')));
  }, []);
  useEffect(() => { load(); }, [load]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (form.password.length < MIN_PASSWORD) {
      notify.error(`La contraseña debe tener al menos ${MIN_PASSWORD} caracteres.`);
      return;
    }
    setBusy(true);
    try {
      await api.post('/api/superadmin/admins', form);
      notify.success(`Cuenta ${form.username} creada. Deberá cambiar la contraseña al entrar.`);
      setForm({ username: '', name: '', password: '' });
      load();
    } catch (err: unknown) {
      notify.error(apiErrorMessage(err, 'No se pudo crear la cuenta.'));
    } finally {
      setBusy(false);
    }
  };

  const update = async (a: SuperAdminAccount, body: Record<string, unknown>, done: string) => {
    setBusy(true);
    try {
      await api.patch(`/api/superadmin/admins/${a.id}`, body);
      notify.success(done);
      load();
    } catch (err: unknown) {
      notify.error(apiErrorMessage(err, 'No se pudo modificar la cuenta.'));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (a: SuperAdminAccount) => {
    if (a.isActive && !window.confirm(`¿Desactivar la cuenta ${a.username}? Dejará de poder entrar y se cerrarán sus sesiones.`)) return;
    void update(a, { isActive: !a.isActive }, a.isActive ? `Cuenta ${a.username} desactivada.` : `Cuenta ${a.username} activada.`);
  };

  const resetPassword = (a: SuperAdminAccount) => {
    const password = window.prompt(`Contraseña nueva para ${a.username} (mínimo ${MIN_PASSWORD} caracteres). Tendrá que cambiarla al entrar.`);
    if (password === null) return;
    if (password.length < MIN_PASSWORD) {
      notify.error(`La contraseña debe tener al menos ${MIN_PASSWORD} caracteres.`);
      return;
    }
    void update(a, { password }, `Contraseña de ${a.username} restablecida.`);
  };

  const resetTwoFactor = (a: SuperAdminAccount) => {
    if (!window.confirm(`¿Quitar la verificación en dos pasos de ${a.username}? Deberá activarla de nuevo.`)) return;
    void update(a, { resetTwoFactor: true }, `Verificación en dos pasos de ${a.username} quitada.`);
  };

  return (
    <div className="p-8 max-w-5xl mx-auto h-full overflow-y-auto space-y-6">
      <div className="flex items-center gap-3">
        <UserCog size={28} className="text-purple-600" />
        <div>
          <h1 className="text-3xl font-bold text-text-primary">Cuentas SuperAdmin</h1>
          <p className="text-sm text-text-secondary">Una cuenta por técnico de informática: así la auditoría muestra quién hizo cada cosa.</p>
        </div>
      </div>

      <form onSubmit={(e) => { void create(e); }} className="bg-white rounded-xl border border-hairline p-4 grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
        <label className="text-sm font-medium text-text-secondary">Usuario
          <input className={input} required value={form.username} onChange={e => setForm(f => ({ ...f, username: e.target.value }))} autoComplete="off" />
        </label>
        <label className="text-sm font-medium text-text-secondary">Nombre y apellidos
          <input className={input} required value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} autoComplete="off" />
        </label>
        <label className="text-sm font-medium text-text-secondary">Contraseña inicial
          <input className={input} type="password" required value={form.password} onChange={e => setForm(f => ({ ...f, password: e.target.value }))} autoComplete="new-password" />
        </label>
        <button type="submit" disabled={busy} className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md bg-purple-600 text-white text-sm font-semibold disabled:opacity-50">
          <Plus size={16} /> Crear cuenta
        </button>
      </form>

      {loadError && (
        <div role="alert" className="rounded-lg bg-red-50 border border-red-100 p-4 text-sm text-red-600 flex items-center justify-between">
          {loadError}
          <button onClick={load} className={btn}>Reintentar</button>
        </div>
      )}
      {!accounts && !loadError && <Loader2 className="animate-spin text-text-neutral" aria-label="Cargando" />}

      {accounts && (
        <table className="w-full text-left text-sm bg-white rounded-xl border border-hairline overflow-hidden">
          <thead className="bg-surface-soft text-text-secondary">
            <tr>
              <th className="px-4 py-3">Usuario</th>
              <th className="px-4 py-3">Nombre</th>
              <th className="px-4 py-3">Estado</th>
              <th className="px-4 py-3">Acciones</th>
            </tr>
          </thead>
          <tbody>
            {accounts.map(a => (
              <tr key={a.id} className="border-t border-hairline" data-account={a.username}>
                <td className="px-4 py-3 font-mono">{a.username}</td>
                <td className="px-4 py-3">{a.name}</td>
                <td className="px-4 py-3">
                  {a.isActive ? 'Activa' : 'Desactivada'}
                  {a.twoFactorEnabled ? ' · con verificación en dos pasos' : ''}
                  {a.mustChangeSecret ? ' · debe cambiar la contraseña' : ''}
                </td>
                <td className="px-4 py-3">
                  {a.isSelf ? (
                    <span className="text-text-neutral">Su cuenta (gestiónela en «Seguridad»)</span>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      <button className={btn} disabled={busy} onClick={() => toggle(a)}>{a.isActive ? 'Desactivar' : 'Activar'}</button>
                      <button className={btn} disabled={busy} onClick={() => resetPassword(a)}>Restablecer contraseña</button>
                      {a.twoFactorEnabled && <button className={btn} disabled={busy} onClick={() => resetTwoFactor(a)}>Quitar verificación en dos pasos</button>}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
