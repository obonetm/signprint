import { useState, useEffect } from 'react';
import { Delete, ArrowLeft, Activity, Check } from 'lucide-react';
import api from '../../lib/api';
import { isValidPin, PIN_MAX_LENGTH, PIN_MIN_LENGTH } from '../../lib/pin';
import type { User } from '../../types/index';
import { useTenant } from '../../contexts/TenantContext';
import { clearSecretChangePending, markSecretChangePending } from '../../lib/secret-change';
import { TotpPrompt } from './TotpPrompt';

interface ProfessionalLoginProps {
  onLogin: (operatorId: string, role: string, name: string) => void;
}

export function ProfessionalLogin({ onLogin }: ProfessionalLoginProps) {
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedOpId, setSelectedOpId] = useState<string>('');
  const [centerName, setCenterName] = useState<string>('');

  const [pin, setPin] = useState('');
  const [errorShake, setErrorShake] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const { clearTenant, tenantName } = useTenant();

  useEffect(() => {
    // Fetch global settings for center name
    api.get('/api/tenants/global-settings')
      .then(res => {
        if (res.data?.global_center_name) {
          setCenterName(res.data.global_center_name);
        }
      })
      .catch(err => console.error('[ProfessionalLogin] Error fetch global settings:', err));

    api.get<User[]>('/api/users')
      .then(res => {
        setUsers(res.data);
        if (res.data.length > 0) {
          const lastId = localStorage.getItem('current_operator_id');
          if (lastId && res.data.some((u: User) => u.operatorId === lastId)) {
            setSelectedOpId(lastId);
          } else {
            setSelectedOpId(res.data[0].operatorId);
          }
        }
      })
      .catch(err => {
        console.error('[ProfessionalLogin] Error fetch users:', err);
        setErrorMsg('Error de conexión al cargar usuarios');
      })
      .finally(() => setLoading(false));
  }, []);

  const [submitting, setSubmitting] = useState(false);

  // E2: IT con verificación en dos pasos: tras el PIN se pide el código de la app
  const [totpPin, setTotpPin] = useState<string | null>(null);
  const [totpError, setTotpError] = useState('');

  const submit = (candidate: string, totp?: string) => {
    if ((submitting && !totp) || !selectedOpId || !isValidPin(candidate)) return;
    setSubmitting(true);
    api.post('/api/users/login', { operatorId: selectedOpId, pin: candidate, ...(totp ? { totp } : {}) })
      .then(res => {
        setTotpPin(null);
        localStorage.setItem('auth_token', res.data.token);
        // H-1: PIN asignado por IT → antes de nada, pantalla de cambio obligatorio
        if (res.data.mustChangeSecret) markSecretChangePending();
        else clearSecretChangePending();
        onLogin(res.data.user.operatorId, res.data.user.role, res.data.user.name);
      })
      .catch(err => {
        const code = err?.response?.data?.code;
        if (code === 'TOTP_REQUIRED' || (code === 'TOTP_INVALID' && totp)) {
          setTotpPin(candidate);
          setTotpError(code === 'TOTP_INVALID' ? 'El código no es correcto.' : '');
          setSubmitting(false);
          return;
        }
        setTotpPin(null);
        console.error('[ProfessionalLogin] Error en login:', err);
        setErrorShake(true);
        // 429 = cuenta bloqueada temporalmente por demasiados intentos: se muestra el aviso del servidor
        const lockedMsg = err?.response?.status === 429 ? err.response?.data?.error : null;
        setErrorMsg(lockedMsg || (err?.response ? 'PIN incorrecto. Inténtalo de nuevo.' : 'Sin conexión con el servidor.'));
        setTimeout(() => {
          setErrorShake(false);
          setPin('');
          setSubmitting(false);
        }, 500);
      });
  };

  const handleDigit = (digit: number) => {
    if (submitting || pin.length >= PIN_MAX_LENGTH) return;
    setErrorMsg('');
    const nextPin = pin + String(digit);
    setPin(nextPin);
    // Con la longitud máxima no cabe otro dígito: se envía sin esperar a "Aceptar"
    if (nextPin.length === PIN_MAX_LENGTH) submit(nextPin);
  };

  const handleDelete = () => {
    setPin(p => p.slice(0, -1));
  };

  if (loading) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-canvas dark:bg-surface-dark">
        <div className="animate-spin rounded-full h-12 w-12 border-b-4 border-brand-500"></div>
      </div>
    );
  }

  return (
    <div className="h-screen w-screen flex items-center justify-center bg-canvas dark:bg-surface-dark p-4">
      {totpPin && (
        <TotpPrompt error={totpError} busy={submitting} onSubmit={code => submit(totpPin, code)}
          onCancel={() => { setTotpPin(null); setPin(''); setSubmitting(false); }} />
      )}

      <div className="w-full max-w-md bg-surface-card dark:bg-surface-dark-elevated rounded-xl border border-hairline dark:border-hairline/20 p-8 sm:p-10 z-10 animate-[slideIn_0.4s_ease-out]">

        {/* Header */}
        <div className="flex flex-col items-center mb-8">
          <div className="w-16 h-16 rounded-xl bg-brand-500/10 text-brand-500 flex items-center justify-center mb-5">
            <Activity size={32} />
          </div>
          <h1 className="text-2xl font-display font-normal text-text-primary dark:text-white text-center flex flex-col items-center gap-1" style={{ letterSpacing: '-0.5px' }}>
            <span>FirmaClínica</span>
            {centerName && (
              <span className="text-[17px] text-brand-500 font-medium">{centerName}</span>
            )}
            {tenantName && (
              <span className="text-[14px] text-text-secondary font-normal">{tenantName}</span>
            )}
          </h1>
          <p className="text-sm text-text-secondary dark:text-text-muted mt-2 text-center font-normal">Selecciona tu perfil e identifícate</p>
        </div>

        {/* User Selector */}
        <div className="mb-8">
          <select
            value={selectedOpId}
            onChange={(e) => {
              setSelectedOpId(e.target.value);
              setPin('');
              setErrorMsg('');
            }}
            className="w-full px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md text-sm text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500/12 focus:border-brand-500 outline-none text-center font-medium transition-colors appearance-none cursor-pointer"
          >
            {users.map(u => (
              <option key={u.id} value={u.operatorId}>
                {u.operatorId} — {u.name}
              </option>
            ))}
          </select>
        </div>

        {/* PIN Indicators */}
        <div className={`flex justify-center gap-4 mb-8 ${errorShake ? 'animate-[shake_0.4s_ease-in-out]' : ''}`}>
          {[...Array(Math.max(PIN_MIN_LENGTH, pin.length))].map((_, i) => (
            <div key={i} className={`w-4 h-4 rounded-full transition-all duration-200 ${i < pin.length
              ? 'bg-brand-500'
              : 'bg-hairline dark:bg-surface-dark'
              }`} />
          ))}
        </div>

        {/* Keypad */}
        <div className="grid grid-cols-3 gap-3 w-full max-w-[260px] mx-auto">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => (
            <button key={n} onClick={() => handleDigit(n)}
              className="w-16 h-16 rounded-md text-2xl font-normal text-text-primary dark:text-white bg-surface-bg dark:bg-surface-dark hover:bg-surface-strong dark:hover:bg-surface-dark-elevated transition-colors flex items-center justify-center mx-auto border border-transparent hover:border-hairline">
              {n}
            </button>
          ))}
          <button onClick={() => submit(pin)} disabled={!isValidPin(pin) || submitting} aria-label="Aceptar"
            className="w-16 h-16 rounded-md text-brand-500 bg-surface-bg dark:bg-surface-dark hover:bg-brand-500/10 disabled:opacity-30 transition-colors flex items-center justify-center mx-auto border border-transparent hover:border-brand-500/20">
            <Check size={24} />
          </button>
          <button onClick={() => handleDigit(0)}
            className="w-16 h-16 rounded-md text-2xl font-normal text-text-primary dark:text-white bg-surface-bg dark:bg-surface-dark hover:bg-surface-strong dark:hover:bg-surface-dark-elevated transition-colors flex items-center justify-center mx-auto border border-transparent hover:border-hairline">
            0
          </button>
          <button onClick={handleDelete}
            className="w-16 h-16 rounded-md text-text-neutral bg-surface-bg dark:bg-surface-dark hover:bg-status-error/10 hover:text-status-error transition-colors flex items-center justify-center mx-auto border border-transparent hover:border-status-error/20">
            <Delete size={24} />
          </button>
        </div>

        {/* Error Feedback */}
        <div className="mt-6 h-6">
          {errorMsg && (
            <p className="text-status-error text-sm font-medium text-center animate-[fadeIn_0.2s_ease-out]">
              {errorMsg}
            </p>
          )}
        </div>

        {/* Cambiar departamento */}
        <button
          onClick={clearTenant}
          className="mt-10 flex items-center justify-center gap-1.5 text-xs text-text-neutral hover:text-text-secondary transition-colors mx-auto"
        >
          <ArrowLeft size={14} />
          <span>Cambiar departamento</span>
        </button>

      </div>
    </div>
  );
}
