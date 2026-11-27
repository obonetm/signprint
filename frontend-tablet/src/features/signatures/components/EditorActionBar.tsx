import type { ReactNode } from 'react';
import { RotateCcw, CheckCircle2, Loader2, AlertTriangle, Ban, BookOpen } from 'lucide-react';
import { canReject, type Rejection } from '../consent';
import type { SignerTexts } from '../i18n';
import type { DocSignerRole } from '../signers';

interface EditorActionBarProps {
  /** B3: fichas de los firmantes (solo en manos del profesional). */
  chips?: ReactNode;
  displayError: string;
  children: ReactNode;
}

/** Barra inferior flotante: firmantes, error y acciones de quien tiene la tablet. */
export function EditorActionBar({ chips, displayError, children }: EditorActionBarProps) {
  return (
    <div className="absolute bottom-0 left-0 right-0 px-4 pb-5 pointer-events-none">
      <div className="pointer-events-auto p-3 rounded-xl bg-white/90 dark:bg-surface-dark/90 border border-white/50 dark:border-hairline/30/60 shadow-black/15 space-y-3">
        {chips}

        <div className="flex items-center justify-between gap-3">
          {displayError && (
            <div className="flex items-center gap-2 mr-auto min-w-0">
              <AlertTriangle size={14} className="text-red-400 shrink-0"/>
              <p className="text-xs text-red-500 dark:text-red-400">{displayError}</p>
            </div>
          )}

          {children}
        </div>
      </div>
    </div>
  );
}

interface SignerActionsProps {
  signerRole: DocSignerRole | null;
  tx: SignerTexts;
  displayError: string;
  rejection: Rejection | null;
  readingBlocked: boolean;
  pagesSeen: number;
  numPages: number;
  /** B4: el documento revoca otro (no admite negativa). */
  revokes: boolean;
  onWithdrawRejection: () => void;
  onOpenReject: () => void;
  onClear: () => void;
  onFinish: () => void;
}

/** Acciones del firmante con la tablet bloqueada (en su idioma). */
export function SignerActions({
  signerRole, tx, displayError, rejection, readingBlocked, pagesSeen, numPages, revokes,
  onWithdrawRejection, onOpenReject, onClear, onFinish,
}: SignerActionsProps) {
  return (
    <>
      {!displayError && (
        <p className="text-sm text-text-secondary dark:text-text-neutral mr-auto flex items-center gap-2">
          {rejection?.role === signerRole
            ? <span className="text-red-700 font-semibold flex items-center gap-2"><Ban size={16}/>{tx.rejectingHint}</span>
            : readingBlocked
              ? <><BookOpen size={16} className="text-brand-500"/><span aria-live="polite">{tx.readAll(pagesSeen, numPages)}</span></>
              : tx.signHint}
        </p>
      )}
      {signerRole && canReject(signerRole) && !revokes && (rejection?.role === signerRole
        ? <button id="btn-withdraw-rejection" onClick={onWithdrawRejection} className="px-4 py-2.5 rounded-xl text-sm font-medium border border-hairline bg-white text-text-secondary">{tx.withdraw}</button>
        : <button id="btn-reject-consent" onClick={onOpenReject} className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold border border-red-300 bg-white text-red-700"><Ban size={14}/> {tx.reject}</button>)}
      <button onClick={onClear} className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium border border-hairline bg-white text-text-secondary">
        <RotateCcw size={14}/> {tx.clearMine}
      </button>
      <button id="btn-finish-turn" onClick={onFinish} disabled={readingBlocked} className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold bg-brand-500 text-white disabled:opacity-50">
        <CheckCircle2 size={14}/> {tx.done}
      </button>
    </>
  );
}

interface ProfessionalActionsProps {
  displayError: string;
  rejection: Rejection | null;
  /** Hay firmantes a los que entregar la tablet. */
  hasHandoff: boolean;
  showIdleHint: boolean;
  professionalHasFields: boolean;
  isSubmitting: boolean;
  canConfirm: boolean;
  onCancelRejection: () => void;
  onClear: () => void;
  onConfirm: () => void;
}

/** Acciones del profesional: borrar su firma, anular la negativa y confirmar el envío. */
export function ProfessionalActions({
  displayError, rejection, hasHandoff, showIdleHint, professionalHasFields, isSubmitting, canConfirm,
  onCancelRejection, onClear, onConfirm,
}: ProfessionalActionsProps) {
  return (
    <>
      {rejection && !displayError && (
        <button onClick={onCancelRejection} className="text-xs text-text-secondary underline mr-auto">Anular la negativa</button>
      )}
      {showIdleHint && (
        <p className="text-xs text-text-neutral dark:text-text-secondary mr-auto">
          {hasHandoff ? 'Entregue la tablet a cada firmante y firme sus propios campos.' : 'Firma los campos requeridos para continuar'}
        </p>
      )}
      {professionalHasFields && (
        <button
          id="btn-clear-signature" onClick={onClear} disabled={isSubmitting} aria-label="Limpiar firmas"
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium transition-all duration-150 border border-hairline dark:border-hairline/30 bg-white dark:bg-surface-dark-elevated text-text-secondary dark:text-text-muted hover:bg-surface-soft dark:hover:bg-surface-dark disabled:opacity-40 disabled:pointer-events-none"
        >
          <RotateCcw size={14} /> Borrar mi firma
        </button>
      )}
      <button
        id="btn-confirm-sign" onClick={onConfirm} disabled={isSubmitting || !canConfirm} aria-label="Confirmar firma y enviar documento"
        className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold transition-all duration-150 bg-gradient-to-r bg-brand-500 text-white hover:from-blue-600 hover:to-indigo-600 disabled:opacity-50 disabled:pointer-events-none"
      >
        {isSubmitting ? <><Loader2 size={14} className="animate-spin"/>Enviando…</> : rejection ? <><Ban size={14} />Registrar la negativa</> : <><CheckCircle2 size={14} />Confirmar</>}
      </button>
    </>
  );
}
