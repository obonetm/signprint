import { CheckCircle2, HandHelping, Ban } from 'lucide-react';
import { canReject, type Rejection } from '../consent';
import { SIGNER_ROLE_LABEL, type DocSignerRole, type SlotDef } from '../signers';

interface SignerProgressChipsProps {
  slots: SlotDef[];
  slotSigned: Partial<Record<DocSignerRole, boolean>>;
  rejection: Rejection | null;
  /** B4: el documento revoca otro (no admite negativa). */
  revokes: boolean;
  isSubmitting: boolean;
  onStart: (role: DocSignerRole) => void;
  onRedo: (role: DocSignerRole) => void;
  onVerbalRejection: (role: DocSignerRole) => void;
}

/** B3 · Profesional: a quién falta entregar la tablet. */
export function SignerProgressChips({ slots, slotSigned, rejection, revokes, isSubmitting, onStart, onRedo, onVerbalRejection }: SignerProgressChipsProps) {
  return (
    <div className="flex flex-wrap items-center gap-2" aria-label="Firmantes">
      {slots.map(s => {
        const done = slotSigned[s.role] === true;
        const rejected = rejection?.role === s.role;
        return (
          <div key={s.role} className={`flex items-center gap-2 pl-3 pr-1 py-1 rounded-full border text-xs ${rejected ? 'border-red-300 bg-red-50 text-red-800' : done ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : 'border-hairline bg-surface-soft text-text-secondary'}`}>
            {rejected ? <Ban size={14}/> : done ? <CheckCircle2 size={14}/> : <HandHelping size={14}/>}
            <span className="font-semibold">{SIGNER_ROLE_LABEL[s.role]}</span>
            <span data-signer-status={s.role}>{rejected ? (done ? 'deniega (firmado)' : 'deniega sin firmar') : done ? 'firmado' : rejection ? 'no hace falta' : s.required ? 'pendiente' : 'opcional'}</span>
            {!done && !rejected && !rejection && canReject(s.role) && !revokes && (
              <button data-verbal-rejection={s.role} onClick={() => onVerbalRejection(s.role)} disabled={isSubmitting} className="px-2 py-1 rounded-full font-semibold text-red-700 hover:bg-red-50">Negativa verbal</button>
            )}
            <button
              data-handoff-role={s.role}
              onClick={() => (done || rejected ? onRedo(s.role) : onStart(s.role))}
              disabled={isSubmitting || (!!rejection && !rejected)}
              className={`px-3 py-1 rounded-full font-semibold ${done ? 'text-text-secondary hover:bg-white' : 'bg-brand-500 text-white'}`}
            >
              {done || rejected ? 'Repetir' : 'Entregar la tablet'}
            </button>
          </div>
        );
      })}
    </div>
  );
}
