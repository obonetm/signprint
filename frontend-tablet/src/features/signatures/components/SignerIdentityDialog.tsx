import { useState } from 'react';
import { UserCheck } from 'lucide-react';
import {
  ID_METHOD_LABEL,
  ID_METHODS,
  ID_TYPE_LABEL,
  ID_TYPES,
  identityError,
  patientPrefill,
  SIGNER_ROLE_LABEL,
  type IdMethod,
  type IdType,
  type SignerIdentity,
  type SlotDef,
} from '../signers';

interface Draft {
  role: SignerIdentity['role'];
  name: string;
  idType: IdType;
  idNumber: string;
  method: IdMethod | '';
  relation: string;
}

interface SignerIdentityDialogProps {
  /** Firmantes que han firmado y hay que identificar (sin el profesional). */
  slots: SlotDef[];
  /** Identidades ya confirmadas (al volver al diálogo). */
  initial: SignerIdentity[];
  /** Datos extraídos del PDF para proponer los del paciente. */
  extractedMetadata?: string | null;
  onConfirm: (identities: SignerIdentity[]) => void;
  onCancel: () => void;
  /** B3: al preparar el traspaso el botón continúa hacia la entrega, no firma. */
  confirmLabel?: string;
}

const inputClass = 'w-full px-3 py-2 bg-surface-soft dark:bg-surface-dark border border-hairline dark:border-hairline/30 rounded-lg text-sm text-ink dark:text-white outline-none focus:ring-2 focus:ring-blue-500';

/**
 * B1 · Identificación de quienes han firmado. La rellena el profesional, que es quien comprueba la identidad;
 * los datos del paciente se proponen a partir del PDF y deben confirmarse.
 */
export function SignerIdentityDialog({ slots, initial, extractedMetadata, onConfirm, onCancel, confirmLabel = 'Confirmar y firmar' }: SignerIdentityDialogProps) {
  const [drafts, setDrafts] = useState<Draft[]>(() => slots.map(slot => {
    const previous = initial.find(i => i.role === slot.role);
    if (previous) return { ...previous };
    const prefill = slot.role === 'PATIENT' ? patientPrefill(extractedMetadata) : { name: '', idType: 'DNI' as IdType, idNumber: '' };
    return { role: slot.role, ...prefill, method: '', relation: '' };
  }));
  const [showErrors, setShowErrors] = useState(false);

  const update = (i: number, patch: Partial<Draft>) => setDrafts(prev => prev.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  const errorOf = (d: Draft) => (d.method === '' ? `${SIGNER_ROLE_LABEL[d.role]}: indique cómo le ha identificado.` : identityError(d as SignerIdentity));
  const errors = drafts.map(errorOf);

  const handleConfirm = () => {
    if (errors.some(Boolean)) {
      setShowErrors(true);
      return;
    }
    onConfirm(drafts as SignerIdentity[]);
  };

  return (
    <div className="fixed inset-0 z-[90] bg-black/60 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="signer-identity-title">
      <div className="bg-white dark:bg-surface-dark-elevated rounded-xl p-6 max-w-lg w-full max-h-[90vh] overflow-y-auto">
        <div className="flex items-center gap-2 mb-1">
          <UserCheck size={20} className="text-brand-500 shrink-0"/>
          <h3 id="signer-identity-title" className="text-lg font-bold text-ink dark:text-white">Identificación de los firmantes</h3>
        </div>
        <p className="text-xs text-text-secondary dark:text-text-neutral mb-4">
          La completa el profesional. Quedará en el registro del documento firmado; en la hoja de evidencias el número de documento aparece parcialmente oculto.
        </p>

        {drafts.map((d, i) => (
          <fieldset key={d.role} className="mb-4 p-3 rounded-lg border border-hairline dark:border-hairline/30 space-y-2">
            <legend className="px-1 text-sm font-semibold text-ink dark:text-white">{SIGNER_ROLE_LABEL[d.role]}</legend>
            <input id={`signer-${i}-name`} aria-label="Nombre y apellidos" placeholder="Nombre y apellidos" value={d.name}
              onChange={e => update(i, { name: e.target.value })} className={inputClass} />
            <div className="flex gap-2">
              <select id={`signer-${i}-idtype`} aria-label="Tipo de documento" value={d.idType}
                onChange={e => update(i, { idType: e.target.value as IdType })} className={`${inputClass} w-40`}>
                {ID_TYPES.map(t => <option key={t} value={t}>{ID_TYPE_LABEL[t]}</option>)}
              </select>
              {d.idType !== 'NINGUNO' && (
                <input id={`signer-${i}-idnumber`} aria-label="Número de documento" placeholder="Número" value={d.idNumber}
                  onChange={e => update(i, { idNumber: e.target.value })} className={inputClass} autoCapitalize="characters" />
              )}
            </div>
            {d.role === 'REPRESENTATIVE' && (
              <input id={`signer-${i}-relation`} aria-label="Relación con el paciente" placeholder="Relación con el paciente (madre, tutor legal…)"
                value={d.relation} onChange={e => update(i, { relation: e.target.value })} className={inputClass} />
            )}
            <select id={`signer-${i}-method`} aria-label="Cómo se ha identificado" value={d.method}
              onChange={e => update(i, { method: e.target.value as IdMethod })} className={inputClass}>
              <option value="">¿Cómo ha comprobado su identidad?</option>
              {ID_METHODS.map(m => <option key={m} value={m}>{ID_METHOD_LABEL[m]}</option>)}
            </select>
            {showErrors && errors[i] && <p className="text-xs text-red-500">{errors[i]}</p>}
          </fieldset>
        ))}

        <div className="flex justify-end gap-2 mt-2">
          <button onClick={onCancel} className="px-4 py-2 rounded-lg text-sm font-medium border border-hairline dark:border-hairline/30 text-text-secondary dark:text-text-muted">
            Volver
          </button>
          <button id="btn-confirm-signers" onClick={handleConfirm} className="px-4 py-2 rounded-lg text-sm font-semibold bg-brand-500 text-white">
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
