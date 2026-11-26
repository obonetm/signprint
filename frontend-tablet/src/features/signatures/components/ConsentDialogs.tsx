import { useState } from 'react';
import { Ban } from 'lucide-react';
import { REJECTION_REASON_MAX, REJECTION_REASON_MIN } from '../consent';
import { SIGNER_ROLE_LABEL, type DocSignerRole } from '../signers';

/**
 * B4 · Diálogos de la denegación del consentimiento.
 */

const textareaClass = 'w-full p-3 bg-surface-soft dark:bg-surface-dark border border-hairline dark:border-hairline/30 rounded-lg text-base text-ink dark:text-white outline-none focus:ring-2 focus:ring-red-500';

interface RejectConsentDialogProps {
  onReject: (reason: string, willSign: boolean) => void;
  onCancel: () => void;
}

/** Lo ve quien tiene la tablet (paciente o representante): no da su consentimiento. */
export function RejectConsentDialog({ onReject, onCancel }: RejectConsentDialogProps) {
  const [reason, setReason] = useState('');
  return (
    <div className="fixed inset-0 z-[98] bg-black/60 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="reject-title">
      <div className="bg-white dark:bg-surface-dark-elevated rounded-xl p-6 max-w-lg w-full space-y-4">
        <div className="flex items-center gap-2">
          <Ban size={22} className="text-red-600 shrink-0"/>
          <h3 id="reject-title" className="text-xl font-bold text-ink dark:text-white">No doy mi consentimiento</h3>
        </div>
        <p className="text-base text-text-secondary dark:text-text-neutral">
          Tiene derecho a no dar su consentimiento. El documento quedará registrado como <strong>denegado</strong>. Si quiere, indique el motivo.
        </p>
        <textarea id="reject-reason" value={reason} onChange={e => setReason(e.target.value)} maxLength={REJECTION_REASON_MAX} rows={3}
          placeholder="Motivo (opcional)" className={textareaClass} />
        <p className="text-sm text-text-secondary dark:text-text-neutral">¿Quiere firmar para dejar constancia de su negativa?</p>
        <div className="flex flex-col sm:flex-row gap-2 sm:justify-end">
          <button onClick={onCancel} className="px-4 py-3 rounded-lg text-sm font-medium border border-hairline dark:border-hairline/30 text-text-secondary dark:text-text-muted">Volver</button>
          <button id="btn-reject-no-sign" onClick={() => onReject(reason, false)} className="px-4 py-3 rounded-lg text-sm font-semibold border border-red-300 text-red-700">Prefiero no firmar</button>
          <button id="btn-reject-sign" onClick={() => onReject(reason, true)} className="px-4 py-3 rounded-lg text-sm font-semibold bg-red-600 text-white">Firmaré mi negativa</button>
        </div>
      </div>
    </div>
  );
}

interface VerbalReasonDialogProps {
  role: DocSignerRole;
  initialReason: string;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
}

/** Lo ve el profesional: la persona deniega sin firmar; el motivo es obligatorio. */
export function VerbalReasonDialog({ role, initialReason, onConfirm, onCancel }: VerbalReasonDialogProps) {
  const [reason, setReason] = useState(initialReason);
  const valid = reason.trim().length >= REJECTION_REASON_MIN;
  return (
    <div className="fixed inset-0 z-[98] bg-black/60 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="verbal-title">
      <div className="bg-white dark:bg-surface-dark-elevated rounded-xl p-6 max-w-lg w-full space-y-3">
        <div className="flex items-center gap-2">
          <Ban size={20} className="text-red-600 shrink-0"/>
          <h3 id="verbal-title" className="text-lg font-bold text-ink dark:text-white">Negativa sin firma: {SIGNER_ROLE_LABEL[role].toLowerCase()}</h3>
        </div>
        <p className="text-sm text-text-secondary dark:text-text-neutral">
          No ha firmado su negativa. Describa lo ocurrido y el motivo que expresa: quedará en la hoja de evidencias, a su nombre, junto a la marca «Consentimiento denegado».
        </p>
        <textarea id="verbal-reason" value={reason} onChange={e => setReason(e.target.value)} maxLength={REJECTION_REASON_MAX} rows={4}
          placeholder="Ej.: manifiesta verbalmente que no desea someterse a la intervención y no quiere firmar" className={textareaClass} />
        <p className="text-[11px] text-text-neutral">{reason.trim().length}/{REJECTION_REASON_MAX} · mínimo {REJECTION_REASON_MIN} caracteres</p>
        <div className="flex justify-end gap-2">
          <button onClick={onCancel} className="px-4 py-2 rounded-lg text-sm font-medium border border-hairline dark:border-hairline/30 text-text-secondary dark:text-text-muted">Volver</button>
          <button id="btn-confirm-verbal" disabled={!valid} onClick={() => onConfirm(reason.trim())} className="px-4 py-2 rounded-lg text-sm font-semibold bg-red-600 text-white disabled:opacity-50">Registrar la negativa</button>
        </div>
      </div>
    </div>
  );
}
