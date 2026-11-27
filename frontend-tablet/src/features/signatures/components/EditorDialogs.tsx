import { Loader2, AlertTriangle } from 'lucide-react';
import { JUSTIFICATION_MAX, JUSTIFICATION_MIN, LEVEL_HINT, type EvidenceShortfall } from '../biometrics/evidence';
import type { SignerTexts } from '../i18n';

/** Capa mientras se envía la firma. */
export function SubmittingOverlay() {
  return (
    <div className="absolute inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-white/60 dark:bg-surface-dark/70" aria-live="assertive" aria-label="Enviando firma al servidor">
      <div className="relative flex items-center justify-center w-16 h-16"><Loader2 size={40} className="text-blue-400 animate-spin"/><span className="absolute w-8 h-8 rounded-full bg-brand-500/10 dark:bg-brand-500/10"/></div>
      <p className="text-sm font-medium text-text-secondary dark:text-text-muted">Registrando campos…</p>
    </div>
  );
}

interface JustificationDialogProps {
  shortfalls: EvidenceShortfall[];
  /** El texto lo guarda el editor: se conserva si el diálogo se vuelve a abrir. */
  justification: string;
  onChange: (value: string) => void;
  onCancel: () => void;
  onConfirm: (justification: string) => void;
}

/** A3: firma por debajo del nivel de evidencia exigido; se puede continuar justificándolo. */
export function JustificationDialog({ shortfalls, justification, onChange, onCancel, onConfirm }: JustificationDialogProps) {
  const justificationLength = justification.trim().length;
  const justificationValid = justificationLength >= JUSTIFICATION_MIN && justificationLength <= JUSTIFICATION_MAX;
  return (
    <div className="fixed inset-0 z-[90] bg-black/60 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="evidence-justification-title">
      <div className="bg-white dark:bg-surface-dark-elevated rounded-xl p-6 max-w-md w-full">
        <div className="flex items-center gap-2 mb-3">
          <AlertTriangle size={20} className="text-amber-500 shrink-0"/>
          <h3 id="evidence-justification-title" className="text-lg font-bold text-ink dark:text-white">Firma por debajo del nivel exigido</h3>
        </div>
        <ul className="text-sm text-text-secondary dark:text-text-neutral mb-3 list-disc pl-5 space-y-1">
          {shortfalls.map(s => (
            <li key={s.field}>
              Firma {s.field}: capturada como <strong>{s.level ?? 'sin datos biométricos'}</strong>; la plantilla pide <strong>{s.required}</strong> ({LEVEL_HINT[s.required]}).
            </li>
          ))}
        </ul>
        <p className="text-xs text-text-secondary dark:text-text-neutral mb-2">
          Puede borrar y volver a firmar con lápiz, o continuar indicando el motivo. Quedará en el registro de auditoría a su nombre.
        </p>
        <textarea
          id="evidence-justification"
          value={justification}
          onChange={e => onChange(e.target.value)}
          maxLength={JUSTIFICATION_MAX}
          rows={3}
          placeholder="Ej.: no hay lápiz disponible en la planta; el paciente no puede sujetar el lápiz"
          className="w-full p-2.5 bg-surface-soft dark:bg-surface-dark border border-hairline dark:border-hairline/30 rounded-lg text-sm text-ink dark:text-white outline-none focus:ring-2 focus:ring-blue-500"
        />
        <p className="text-[10px] text-text-neutral mt-1">{justificationLength}/{JUSTIFICATION_MAX} · mínimo {JUSTIFICATION_MIN} caracteres</p>
        <div className="flex justify-end gap-2 mt-4">
          <button
            onClick={onCancel}
            className="px-4 py-2 rounded-lg text-sm font-medium border border-hairline dark:border-hairline/30 text-text-secondary dark:text-text-muted"
          >
            Volver a firmar
          </button>
          <button
            id="btn-confirm-justification"
            disabled={!justificationValid}
            onClick={() => onConfirm(justification.trim())}
            className="px-4 py-2 rounded-lg text-sm font-semibold bg-brand-500 text-white disabled:opacity-50"
          >
            Firmar con justificación
          </button>
        </div>
      </div>
    </div>
  );
}

interface IdleWarningProps {
  locked: boolean;
  remainingSeconds: number;
  /** CFG-8: con la tablet en manos del firmante, en su idioma. */
  texts: SignerTexts;
}

/** Aviso de inactividad antes de cerrar el documento o pedir que se devuelva la tablet. */
export function IdleWarning({ locked, remainingSeconds, texts }: IdleWarningProps) {
  return (
    <div className="fixed inset-0 z-[100] bg-black/60 flex items-center justify-center p-4 animate-[fadeIn_0.2s_ease-out]">
      <div className="bg-white dark:bg-surface-dark-elevated rounded-xl p-8 max-w-sm w-full text-center transform animate-[slideUp_0.3s_ease-out]">
        <div className="w-20 h-20 bg-orange-100 dark:bg-orange-900/30 text-orange-500 rounded-full flex items-center justify-center mx-auto mb-6"><AlertTriangle className="w-10 h-10 animate-pulse"/></div>
        <h3 className="text-2xl font-bold text-ink dark:text-white mb-2">{texts.idleTitle}</h3>
        <p className="text-text-secondary dark:text-text-neutral mb-6 text-lg">
          {locked ? texts.idleSigner : 'La sesión se cerrará por inactividad en'} <strong className="text-orange-500">{remainingSeconds}</strong> {texts.seconds}.
        </p>
        <p className="text-sm text-text-neutral">{texts.tapToContinue}</p>
      </div>
    </div>
  );
}
