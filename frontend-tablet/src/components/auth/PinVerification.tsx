import { useState, useCallback } from 'react';
import { Lock, Delete, ChevronLeft, Check } from 'lucide-react';
import api from '../../lib/api';
import { isValidPin, PIN_MAX_LENGTH, PIN_MIN_LENGTH } from '../../lib/pin';
import type { Document } from '../../types/index';
import { markSecretChangePending } from '../../lib/secret-change';

interface PinVerificationProps {
  document?: Document;
  title?: string;
  subtitle?: React.ReactNode;
  onSuccess: (operatorId: string) => void;
  onCancel: () => void;
}

export function PinVerification({ document, title, subtitle, onSuccess, onCancel }: PinVerificationProps) {
  const [pin, setPin] = useState<string>('');
  const [errorShake, setErrorShake] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [isVerifying, setIsVerifying] = useState(false);

  // Sin operador identificado no se puede firmar: nunca se usa un operador por defecto (L2)
  const operatorId = localStorage.getItem('current_operator_id');

  const verify = useCallback((candidate: string) => {
    if (!operatorId || isVerifying || !isValidPin(candidate)) return;
    setIsVerifying(true);
    setErrorMsg('');

    api.post('/api/users/login', { operatorId, pin: candidate })
      .then((res) => {
        if (res.data && res.data.token) {
          localStorage.setItem('auth_token', res.data.token);
          localStorage.setItem('current_operator_id', res.data.user?.operatorId || operatorId);
        }
        // H-1: con el PIN pendiente de cambio no se abre el documento: la App pide cambiarlo
        if (res.data?.mustChangeSecret) {
          markSecretChangePending();
          onCancel();
          return;
        }
        onSuccess(operatorId);
      })
      .catch(err => {
        console.error('[PinVerification] Error al verificar operador:', err);
        const status = err?.response?.status;
        setErrorMsg(
          status === 429 ? (err.response?.data?.error || 'Cuenta bloqueada temporalmente.')
          : status ? 'PIN incorrecto. Inténtalo de nuevo.'
          : 'Sin conexión con el servidor. Inténtalo de nuevo.'
        );
        setErrorShake(true);
        setTimeout(() => {
          setErrorShake(false);
          setPin('');
          setIsVerifying(false);
        }, 500);
      });
  }, [operatorId, isVerifying, onSuccess, onCancel]);

  const handleNumber = (num: number) => {
    if (isVerifying || pin.length >= PIN_MAX_LENGTH) return;
    const next = pin + num;
    setPin(next);
    setErrorMsg('');
    // Con la longitud máxima no cabe otro dígito: se envía sin esperar a "Aceptar"
    if (next.length === PIN_MAX_LENGTH) verify(next);
  };

  const handleDelete = () => {
    setPin(prev => prev.slice(0, -1));
  };

  const dots = Math.max(PIN_MIN_LENGTH, pin.length);

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-surface-dark/60 animate-[fadeIn_0.2s_ease-out]">
      <div className="w-full max-w-sm bg-surface-card dark:bg-surface-dark-elevated rounded-xl border border-hairline dark:border-hairline/20 p-8 flex flex-col items-center animate-[slideUp_0.3s_ease-out] relative">
        
        {/* Botón de Cancelar */}
        <button 
          onClick={onCancel}
          className="absolute top-5 left-5 text-text-neutral hover:text-text-primary transition-colors p-2 rounded-full hover:bg-surface-strong"
          aria-label="Cancelar"
        >
          <ChevronLeft size={24} />
        </button>

        {/* Cabecera */}
        <div className="w-16 h-16 bg-brand-500/10 text-brand-500 rounded-full flex items-center justify-center mb-4">
          <Lock size={32} />
        </div>
        <h2 className="text-xl font-semibold text-text-primary dark:text-white mb-2 text-center">
          {title || 'Identificación de Profesional'}
        </h2>
        <p className="text-sm text-text-secondary dark:text-text-muted text-center mb-8 px-4">
          {subtitle ? subtitle : (
            <>
              Autorización requerida para abrir: <br/>
              <strong className="text-text-primary dark:text-white">{document?.filename}</strong>
            </>
          )}
        </p>

        {!operatorId ? (
          <p role="alert" className="text-sm text-status-error text-center mb-4 px-4">
            No hay ningún profesional identificado en esta tablet. Cierre la sesión e identifíquese de nuevo para poder firmar.
          </p>
        ) : (
        <>
        {/* Indicadores de PIN (Puntos) */}
        <div className={`flex gap-4 mb-4 ${errorShake ? 'animate-[shake_0.4s_ease-in-out]' : ''}`}>
          {[...Array(dots)].map((_, i) => (
            <div 
              key={i}
              className={`w-4 h-4 rounded-full transition-all duration-200 ${
                i < pin.length 
                  ? 'bg-brand-500' 
                  : 'bg-hairline dark:bg-surface-dark'
              }`}
            />
          ))}
        </div>
        <p className="h-5 mb-4 text-sm text-status-error text-center">{errorMsg}</p>

        {/* Teclado Numérico */}
        <div className="grid grid-cols-3 gap-6 w-full max-w-[280px]">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((num) => (
            <button
              key={num}
              onClick={() => handleNumber(num)}
              className="w-[72px] h-[72px] rounded-full text-3xl font-normal text-text-primary dark:text-white bg-transparent border border-hairline dark:border-hairline/20 hover:bg-surface-strong dark:hover:bg-surface-dark transition-colors flex items-center justify-center mx-auto"
            >
              {num}
            </button>
          ))}
          <button
            onClick={() => verify(pin)}
            disabled={!isValidPin(pin) || isVerifying}
            className="w-[72px] h-[72px] rounded-full text-brand-500 bg-transparent border border-brand-500/40 hover:bg-brand-500/10 disabled:opacity-30 disabled:hover:bg-transparent transition-colors flex items-center justify-center mx-auto"
            aria-label="Aceptar"
          >
            <Check size={28} strokeWidth={1.5} />
          </button>
          <button
            onClick={() => handleNumber(0)}
            className="w-[72px] h-[72px] rounded-full text-3xl font-normal text-text-primary dark:text-white bg-transparent border border-hairline dark:border-hairline/20 hover:bg-surface-strong dark:hover:bg-surface-dark transition-colors flex items-center justify-center mx-auto"
          >
            0
          </button>
          <button
            onClick={handleDelete}
            className="w-[72px] h-[72px] rounded-full text-text-neutral bg-transparent hover:bg-status-error/10 hover:text-status-error transition-colors flex items-center justify-center mx-auto"
            aria-label="Borrar"
          >
            <Delete size={28} strokeWidth={1.5} />
          </button>
        </div>
        </>
        )}
      </div>
    </div>
  );
}
