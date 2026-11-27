import React, { useState } from 'react';
import { publicApi } from '../../lib/api';
import { Shield, Loader2, ArrowLeft } from 'lucide-react';
import { ForcedSecretChange } from './ForcedSecretChange';
import { TotpPrompt } from './TotpPrompt';
import { apiErrorMessage } from '../../lib/api-error';
import { sessionStore } from '../../lib/session';

/** Igual que SUPERADMIN_PASSWORD_MIN_LENGTH del servidor (backend/src/constants.ts) */
const SUPERADMIN_PASSWORD_MIN_LENGTH = 12;

interface SuperAdminLoginProps {
  onBack: () => void;
  onLogin: (id: string, role: string, name: string) => void;
}

export const SuperAdminLogin: React.FC<SuperAdminLoginProps> = ({ onBack, onLogin }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  // H-1: contraseña inicial pendiente de cambio: el token solo sirve para cambiarla
  const [pending, setPending] = useState<{ token: string; password: string } | null>(null);

  // E2: segundo paso (código de la app) si la cuenta tiene la verificación en dos pasos
  const [askTotp, setAskTotp] = useState(false);
  const [totpError, setTotpError] = useState('');

  const handleSubmit = async (e: React.FormEvent | null, totp?: string) => {
    e?.preventDefault();
    if (!username || !password) {
      setError('Por favor, completa todos los campos.');
      return;
    }

    setError(null);
    setIsLoading(true);

    try {
      const response = await publicApi.post(`/api/superadmin/login`, { username, password, ...(totp ? { totp } : {}) });
      setAskTotp(false);
      
      const { token, user, mustChangeSecret } = response.data;
      if (mustChangeSecret) {
        setPending({ token, password });
        return;
      }
      // Set the token
      sessionStore.set('auth_token', token);
      
      // Use standard auth flow to register as SUPERADMIN
      onLogin('superadmin', user.role, user.name);
      
    } catch (err: unknown) {
      const code = (err as { response?: { data?: { code?: string } } })?.response?.data?.code;
      if (code === 'TOTP_REQUIRED' || (code === 'TOTP_INVALID' && totp)) {
        setAskTotp(true);
        setTotpError(code === 'TOTP_INVALID' ? 'El código no es correcto.' : '');
        return;
      }
      setAskTotp(false);
      setError(apiErrorMessage(err, 'Error al conectar con el servidor.'));
    } finally {
      setIsLoading(false);
    }
  };

  if (askTotp) {
    return <TotpPrompt error={totpError} busy={isLoading} onSubmit={code => { void handleSubmit(null, code); }} onCancel={() => setAskTotp(false)} />;
  }

  if (pending) {
    return (
      <ForcedSecretChange
        kind="password"
        title="Cambie la contraseña de administración"
        subtitle="Está usando la contraseña inicial generada en la instalación. Elija una nueva para continuar."
        rule={`Al menos ${SUPERADMIN_PASSWORD_MIN_LENGTH} caracteres.`}
        validate={(value) => (value.length >= SUPERADMIN_PASSWORD_MIN_LENGTH ? null : `La contraseña debe tener al menos ${SUPERADMIN_PASSWORD_MIN_LENGTH} caracteres.`)}
        currentSecret={pending.password}
        onSubmit={async (currentPassword, newPassword) => {
          const { data } = await publicApi.post(`/api/superadmin/change-password`, { currentPassword, newPassword }, {
            headers: { Authorization: `Bearer ${pending.token}` },
          });
          sessionStore.set('auth_token', data.token);
          setPending(null);
          onLogin('superadmin', data.user.role, data.user.name);
        }}
        onCancel={() => { setPending(null); setPassword(''); }}
        cancelLabel="Volver"
      />
    );
  }

  return (
    <div className="min-h-screen bg-brand-50 flex flex-col justify-center py-12 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md relative">
        <button
          onClick={onBack}
          className="absolute -top-12 -left-4 flex items-center gap-1.5 px-3 py-2 rounded-full text-text-neutral hover:text-text-primary hover:bg-surface-strong transition-colors text-xs font-medium"
        >
          <ArrowLeft size={16} />
          Volver a Inicio
        </button>
        <div className="flex flex-col items-center justify-center mb-8">
          <div className="w-16 h-16 rounded-xl bg-purple-500/10 text-purple-600 flex items-center justify-center mb-4">
            <Shield size={32} />
          </div>
          <h2 className="text-3xl font-bold text-center text-text-primary">
            Acceso Global
          </h2>
          <p className="mt-2 text-center text-text-secondary text-sm">
            Administración Central del Hospital
          </p>
        </div>

        <div className="bg-surface-base py-8 px-4 shadow-soft sm:rounded-2xl sm:px-10 border border-brand-100">
          <form className="space-y-6" onSubmit={handleSubmit}>
            <div>
              <label className="block text-sm font-medium text-text-secondary">
                Usuario
              </label>
              <div className="mt-1">
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="appearance-none block w-full px-3 py-3 border border-brand-200 rounded-xl shadow-sm placeholder-text-muted focus:outline-none focus:ring-brand-500 focus:border-brand-500 transition-shadow bg-surface-subtle"
                  placeholder="admin"
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-text-secondary">
                Contraseña
              </label>
              <div className="mt-1">
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="appearance-none block w-full px-3 py-3 border border-brand-200 rounded-xl shadow-sm placeholder-text-muted focus:outline-none focus:ring-brand-500 focus:border-brand-500 transition-shadow bg-surface-subtle"
                  placeholder="••••••••"
                />
              </div>
            </div>

            {error && (
              <div className="rounded-lg bg-red-50 p-4 border border-red-100">
                <p className="text-sm text-red-600 font-medium text-center">{error}</p>
              </div>
            )}

            <div>
              <button
                type="submit"
                disabled={isLoading}
                className="w-full flex justify-center py-3 px-4 border border-transparent rounded-xl shadow-sm text-sm font-semibold text-white bg-purple-600 hover:bg-purple-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-purple-500 disabled:opacity-50 disabled:cursor-not-allowed transition-all active:scale-[0.98]"
              >
                {isLoading ? <Loader2 className="animate-spin" size={20} /> : 'Iniciar Sesión'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
