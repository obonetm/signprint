import { Check, Delete } from 'lucide-react';
import { isValidPin, PIN_MIN_LENGTH } from '../../lib/pin';

/**
 * Indicadores y teclado numérico del PIN (AUDITORIA DUP-13). Lo usan el login del profesional y la
 * verificación antes de firmar; antes cada uno tenía su copia. `variant` solo cambia el aspecto.
 */
interface PinPadProps {
  pin: string;
  shake: boolean;
  busy: boolean;
  onDigit: (digit: number) => void;
  onDelete: () => void;
  onSubmit: () => void;
  variant?: 'round' | 'square';
  /** Se pinta entre los indicadores y el teclado (el mensaje de error de la verificación). */
  children?: React.ReactNode;
}

const STYLES = {
  round: {
    dots: 'mb-4',
    grid: 'gap-6 max-w-[280px]',
    key: 'w-[72px] h-[72px] rounded-full bg-transparent border border-hairline dark:border-hairline/20 hover:bg-surface-strong dark:hover:bg-surface-dark text-3xl',
    ok: 'w-[72px] h-[72px] rounded-full bg-transparent border border-brand-500/40 disabled:hover:bg-transparent',
    del: 'w-[72px] h-[72px] rounded-full bg-transparent',
    icon: 28,
  },
  square: {
    dots: 'justify-center mb-8',
    grid: 'gap-3 max-w-[260px] mx-auto',
    key: 'w-16 h-16 rounded-md bg-surface-bg dark:bg-surface-dark hover:bg-surface-strong dark:hover:bg-surface-dark-elevated border border-transparent hover:border-hairline text-2xl',
    ok: 'w-16 h-16 rounded-md bg-surface-bg dark:bg-surface-dark border border-transparent hover:border-brand-500/20',
    del: 'w-16 h-16 rounded-md bg-surface-bg dark:bg-surface-dark border border-transparent hover:border-status-error/20',
    icon: 24,
  },
} as const;

export function PinPad({ pin, shake, busy, onDigit, onDelete, onSubmit, variant = 'square', children }: PinPadProps) {
  const s = STYLES[variant];
  const digitKey = (n: number) => (
    <button key={n} onClick={() => onDigit(n)}
      className={`${s.key} font-normal text-text-primary dark:text-white transition-colors flex items-center justify-center mx-auto`}>
      {n}
    </button>
  );
  return (
    <>
      <div className={`flex gap-4 ${s.dots} ${shake ? 'animate-[shake_0.4s_ease-in-out]' : ''}`}>
        {[...Array(Math.max(PIN_MIN_LENGTH, pin.length))].map((_, i) => (
          <div key={i} className={`w-4 h-4 rounded-full transition-all duration-200 ${i < pin.length ? 'bg-brand-500' : 'bg-hairline dark:bg-surface-dark'}`} />
        ))}
      </div>
      {children}
      <div className={`grid grid-cols-3 w-full ${s.grid}`}>
        {[1, 2, 3, 4, 5, 6, 7, 8, 9].map(digitKey)}
        <button onClick={onSubmit} disabled={!isValidPin(pin) || busy} aria-label="Aceptar"
          className={`${s.ok} text-brand-500 hover:bg-brand-500/10 disabled:opacity-30 transition-colors flex items-center justify-center mx-auto`}>
          <Check size={s.icon} strokeWidth={variant === 'round' ? 1.5 : 2} />
        </button>
        {digitKey(0)}
        <button onClick={onDelete} aria-label="Borrar"
          className={`${s.del} text-text-neutral hover:bg-status-error/10 hover:text-status-error transition-colors flex items-center justify-center mx-auto`}>
          <Delete size={s.icon} strokeWidth={variant === 'round' ? 1.5 : 2} />
        </button>
      </div>
    </>
  );
}
