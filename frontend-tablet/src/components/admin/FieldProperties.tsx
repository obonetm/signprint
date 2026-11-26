import type { TemplateElement } from '../editor/TemplatePdfCanvas';
import { FIELD_TYPE_LABEL } from '../../features/signatures/fields';
import { DOC_SIGNER_ROLES, SIGNER_ROLE_LABEL, type DocSignerRole } from '../../features/signatures/signers';

interface FieldPropertiesProps {
  element: TemplateElement;
  onChange: (partial: Partial<TemplateElement>) => void;
}

const inputClass = 'w-full p-2 bg-surface-soft dark:bg-surface-dark border border-hairline dark:border-hairline/30 rounded-lg text-xs text-ink dark:text-white';

/** Convierte un texto de opciones (una por línea o separadas por «;») en lista. */
export function parseOptions(text: string): string[] {
  return text.split(/[\n;]/).map(o => o.trim()).filter(Boolean).slice(0, 50);
}

const toNumber = (v: string): number | undefined => (v.trim() === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));

/**
 * B2 · Propiedades de un campo que no es de firma: etiqueta, obligatorio y lo propio de cada tipo
 * (opciones del desplegable, grupo y valor de la opción, límites del número, firmante del nombre).
 */
export function FieldProperties({ element: el, onChange }: FieldPropertiesProps) {
  const canBeRequired = ['texto', 'numero', 'desplegable', 'checkbox', 'radio'].includes(el.type);
  return (
    <div className="p-3 rounded-xl border border-hairline dark:border-hairline/30 bg-white dark:bg-surface-dark space-y-2">
      <p className="text-xs font-semibold text-text-primary dark:text-white">{FIELD_TYPE_LABEL[el.type]} · página {el.page}</p>
      <input aria-label="Etiqueta del campo" placeholder="Etiqueta (p. ej. Alergias conocidas)" value={el.label ?? ''} maxLength={100}
        onChange={e => onChange({ label: e.target.value || undefined })} className={inputClass} />

      {el.type === 'desplegable' && (
        <textarea aria-label="Opciones del desplegable" rows={3} placeholder="Una opción por línea"
          value={(el.options ?? []).join('\n')} onChange={e => onChange({ options: parseOptions(e.target.value) })} className={inputClass} />
      )}

      {el.type === 'radio' && (
        <div className="flex gap-2">
          <input aria-label="Grupo de la opción" placeholder="Grupo" value={el.group ?? ''}
            onChange={e => onChange({ group: e.target.value.replace(/[^\w-]/g, '-') || undefined })} className={inputClass} />
          <input aria-label="Valor de la opción" placeholder="Valor (p. ej. Sí)" value={el.value ?? ''} maxLength={100}
            onChange={e => onChange({ value: e.target.value || undefined })} className={inputClass} />
        </div>
      )}

      {el.type === 'numero' && (
        <div className="flex gap-2">
          <input aria-label="Mínimo" placeholder="Mínimo" inputMode="decimal" value={el.min ?? ''}
            onChange={e => onChange({ min: toNumber(e.target.value) })} className={inputClass} />
          <input aria-label="Máximo" placeholder="Máximo" inputMode="decimal" value={el.max ?? ''}
            onChange={e => onChange({ max: toNumber(e.target.value) })} className={inputClass} />
        </div>
      )}

      {el.type === 'nombre' && (
        <select aria-label="Firmante cuyo nombre se escribe" value={el.signerRole ?? 'PATIENT'}
          onChange={e => onChange({ signerRole: e.target.value as DocSignerRole })} className={inputClass}>
          {DOC_SIGNER_ROLES.map(r => <option key={r} value={r}>Nombre de: {SIGNER_ROLE_LABEL[r]}</option>)}
        </select>
      )}

      {el.type === 'fecha' && <p className="text-[10px] text-text-neutral">La fecha la pone el servidor al firmar.</p>}

      {canBeRequired && (
        <select aria-label="Quién rellena el campo" value={el.filledBy ?? 'PROFESSIONAL'}
          onChange={e => onChange({ filledBy: e.target.value === 'PROFESSIONAL' ? undefined : e.target.value as DocSignerRole })} className={inputClass}>
          {DOC_SIGNER_ROLES.map(r => <option key={r} value={r}>Lo rellena: {SIGNER_ROLE_LABEL[r]}</option>)}
        </select>
      )}

      {canBeRequired && (
        <label className="flex items-center gap-2 text-xs text-text-secondary dark:text-text-neutral">
          <input type="checkbox" checked={el.required === true} onChange={e => onChange({ required: e.target.checked || undefined })} />
          {el.type === 'checkbox' ? 'Debe marcarse para firmar' : el.type === 'radio' ? 'Hay que elegir una opción del grupo' : 'Obligatorio'}
        </label>
      )}
    </div>
  );
}
