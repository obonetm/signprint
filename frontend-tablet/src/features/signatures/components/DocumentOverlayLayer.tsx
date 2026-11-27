import React from 'react';
import BiometricSignaturePad, { BiometricSignaturePadRef } from './BiometricSignaturePad';
import { levelRank, type FieldEvidencePolicy } from '../biometrics/evidence';
import { SIGNER_ROLE_LABEL, type DocSignerRole } from '../signers';
import { isSignatureType, previewSignDate, selectRadio, type FieldType } from '../fields';
import { isValueFieldType } from '../handoff';
import { TEMPLATE_CANVAS_WIDTH, pdfDisplayWidth } from '../geometry';

/** B2: todos los tipos de campo (ver ../fields.ts). */
export type ElementType = FieldType;

export interface TemplateElement extends FieldEvidencePolicy {
  id: string;
  type: ElementType;
  x: number;
  y: number;
  width: number;
  height: number;
  page: number;
  /** B1 (firma, iniciales, nombre): de qué firmante es; sin rol, el paciente */
  signerRole?: DocSignerRole;
  /** B1 (firma, iniciales): el firmante puede no firmar (p. ej. testigo) */
  signerOptional?: boolean;
  /** B3 (campos de valor): quién lo rellena en la tablet; sin él, el profesional */
  filledBy?: DocSignerRole;
  /** B2: texto que ve quien rellena el campo (y que nombra el campo en los errores) */
  label?: string;
  /** B2: obligatorio (texto, número, desplegable, casilla marcada, grupo de opciones) */
  required?: boolean;
  /** B2 (desplegable): opciones */
  options?: string[];
  /** B2 (radio): grupo y valor de la opción */
  group?: string;
  value?: string;
  /** B2 (número): límites */
  min?: number;
  max?: number;
}

/** Etiqueta sobre el campo de firma: quién firma (B1) y, si la plantilla lo exige, con lápiz (A3). */
export function fieldCaption(el: TemplateElement): string {
  const parts = [SIGNER_ROLE_LABEL[el.signerRole ?? 'PATIENT']];
  if (el.type === 'iniciales') parts.push('iniciales');
  if (el.signerOptional) parts.push('opcional');
  if (requiresPen(el)) parts.push('con lápiz');
  else if (el.minEvidenceLevel) parts.push(`nivel ${el.minEvidenceLevel}`);
  return parts.join(' · ');
}

/** A3: si la firma exige N2 o más, el lienzo solo acepta lápiz (rechazo de dedo y palma). */
export const requiresPen = (el: FieldEvidencePolicy): boolean =>
  !!el.minEvidenceLevel && levelRank(el.minEvidenceLevel) >= levelRank('N2') && !el.allowEvidenceOverride;

interface DocumentOverlayLayerProps {
  templateElements: TemplateElement[];
  currentPage: number;
  containerWidth: number;
  fieldValues: Record<string, string | boolean>;
  setFieldValues: React.Dispatch<React.SetStateAction<Record<string, string | boolean>>>;
  sigCanvasRefs: React.MutableRefObject<Record<string, BiometricSignaturePadRef | null>>;
  handleSignEnd: () => void;
  /** B3: ¿puede tocarlo quien tiene la tablet ahora? Sin función, todo es editable. */
  isEditable?: (el: TemplateElement) => boolean;
}

const BOX_CLASS: Record<string, string> = {
  firma: 'border-2 border-dashed border-blue-400 bg-blue-50/20 dark:bg-blue-900/20',
  iniciales: 'border-2 border-dashed border-blue-400 bg-blue-50/20 dark:bg-blue-900/20',
  texto: 'border-b-2 border-gray-400 bg-yellow-50/70',
  numero: 'border-b-2 border-gray-400 bg-yellow-50/70',
  desplegable: 'border-b-2 border-gray-400 bg-yellow-50/70',
  fecha: 'border border-dashed border-gray-300 bg-gray-50/70',
  nombre: 'border border-dashed border-gray-300 bg-gray-50/70',
  checkbox: 'border-2 border-emerald-400 bg-emerald-50/50',
  radio: 'border-2 border-emerald-400 bg-emerald-50/50 rounded-full',
};

const inputClass = 'w-full h-full bg-transparent outline-none text-sm px-1 text-ink placeholder-gray-400 text-center';

export function DocumentOverlayLayer({
  templateElements,
  currentPage,
  containerWidth,
  fieldValues,
  setFieldValues,
  sigCanvasRefs,
  handleSignEnd,
  isEditable,
}: DocumentOverlayLayerProps) {
  const setValue = (id: string, value: string | boolean) => setFieldValues(prev => ({ ...prev, [id]: value }));
  const placeholder = (el: TemplateElement, fallback: string) => `${el.label ?? fallback}${el.required ? ' *' : ''}`;

  return (
    <div className="absolute top-0 left-0 pointer-events-none" style={{ width: '100%', height: '100%' }}>
      {/* Todos los campos quedan montados (los de otras páginas, ocultos): así un lienzo firmado no se borra
          al cambiar de página, que es lo que hace quien recorre el documento antes de firmar (B3). */}
      {templateElements.map(el => {
        const pdfWidth = pdfDisplayWidth(containerWidth);
        const scale = pdfWidth / TEMPLATE_CANVAS_WIDTH;
        const onPage = el.page === currentPage;
        const editable = isEditable ? isEditable(el) : true;
        // Fecha y nombre los pone el servidor: no se atenúan; el resto se atenúa si ahora no es de quien tiene la tablet
        const dim = !editable && (isSignatureType(el.type) || isValueFieldType(el.type));

        return (
          <div
            key={el.id}
            data-field-id={el.id}
            data-editable={editable ? 'true' : 'false'}
            aria-hidden={!onPage}
            className={`absolute flex items-center justify-center ${BOX_CLASS[el.type] ?? ''} ${onPage && editable ? 'pointer-events-auto' : 'pointer-events-none'} ${dim ? 'opacity-60' : ''}`}
            style={{ left: el.x * scale, top: el.y * scale, width: el.width * scale, height: el.height * scale, visibility: onPage ? 'visible' : 'hidden' }}
            title={el.label}
          >
            {isSignatureType(el.type) && (
              <>
                <BiometricSignaturePad
                  ref={(ref) => { sigCanvasRefs.current[el.id] = ref; }}
                  onEnd={handleSignEnd}
                  penColor="#1e3a8a"
                  lineWidth={el.type === 'iniciales' ? 2 : 2.5}
                  penOnly={requiresPen(el)}
                  className="w-full h-full"
                />
                <span className="absolute -top-5 left-0 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-brand-500 text-white pointer-events-none whitespace-nowrap">
                  {fieldCaption(el)}
                </span>
              </>
            )}
            {el.type === 'texto' && (
              <input disabled={!editable} type="text" aria-label={el.label ?? 'Texto'} value={(fieldValues[el.id] as string) || ''}
                onChange={(e) => setValue(el.id, e.target.value)} maxLength={500} className={inputClass} placeholder={placeholder(el, 'Texto…')} />
            )}
            {el.type === 'numero' && (
              <input disabled={!editable} type="text" inputMode="decimal" aria-label={el.label ?? 'Número'} value={(fieldValues[el.id] as string) || ''}
                onChange={(e) => setValue(el.id, e.target.value)} className={inputClass} placeholder={placeholder(el, 'Número')} />
            )}
            {el.type === 'desplegable' && (
              <select disabled={!editable} aria-label={el.label ?? 'Opción'} value={(fieldValues[el.id] as string) || ''}
                onChange={(e) => setValue(el.id, e.target.value)} className={`${inputClass} cursor-pointer`}>
                <option value="">{placeholder(el, 'Elija…')}</option>
                {(el.options ?? []).map(o => <option key={o} value={o}>{o}</option>)}
              </select>
            )}
            {el.type === 'fecha' && (
              <span className="text-xs text-text-secondary select-none" title="La pone el sistema al firmar">{previewSignDate()}</span>
            )}
            {el.type === 'nombre' && (
              <span className="text-[10px] text-text-secondary select-none text-center px-1" title="Se rellena con la identificación del firmante">
                Nombre: {SIGNER_ROLE_LABEL[el.signerRole ?? 'PATIENT']}
              </span>
            )}
            {el.type === 'checkbox' && (
              <input disabled={!editable} type="checkbox" aria-label={el.label ?? 'Casilla'} checked={(fieldValues[el.id] as boolean) || false}
                onChange={(e) => setValue(el.id, e.target.checked)} className="w-full h-full cursor-pointer accent-emerald-600" style={{ margin: 0 }} />
            )}
            {el.type === 'radio' && (
              <input disabled={!editable} type="radio" name={`grupo-${el.group}`} aria-label={el.label ?? el.value ?? 'Opción'} checked={fieldValues[el.id] === true}
                onChange={() => setFieldValues(prev => selectRadio(templateElements, prev, el))}
                className="w-full h-full cursor-pointer accent-emerald-600" style={{ margin: 0 }} />
            )}
          </div>
        );
      })}
    </div>
  );
}
