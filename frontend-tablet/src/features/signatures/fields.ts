// ============================================================================
// Campos de las plantillas (plan de evolución, B2)
// ============================================================================
// Réplica de backend/src/services/template-fields.ts: tipos y validación de
// valores. El servidor vuelve a validar y toma la geometría de la plantilla.
// ============================================================================

import type { SignatureElement } from '../../types';

export const FIELD_TYPES = ['firma', 'iniciales', 'texto', 'numero', 'fecha', 'nombre', 'checkbox', 'radio', 'desplegable'] as const;
export type FieldType = typeof FIELD_TYPES[number];

export const FIELD_TYPE_LABEL: Record<FieldType, string> = {
  firma: 'Firma',
  iniciales: 'Iniciales',
  texto: 'Texto',
  numero: 'Número',
  fecha: 'Fecha de firma (automática)',
  nombre: 'Nombre del firmante (automático)',
  checkbox: 'Casilla',
  radio: 'Opción (grupo)',
  desplegable: 'Desplegable',
};

/** Trazo manuscrito del firmante de su rol. */
export const isSignatureType = (t: string): boolean => t === 'firma' || t === 'iniciales';
/** Los rellena el servidor al firmar; la tablet solo los muestra. */
export const isSystemType = (t: string): boolean => t === 'fecha' || t === 'nombre';

/** Lo que necesitan la validación y la composición de un campo. */
export interface FieldDef {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  page: number;
  label?: string;
  required?: boolean;
  options?: string[];
  group?: string;
  value?: string;
  min?: number;
  max?: number;
}

export type FieldValues = Record<string, string | boolean>;

const name = (f: FieldDef) => (f.label ? `«${f.label}»` : 'un campo obligatorio');

/** Primer problema con los valores (mismas reglas que el servidor), o null. */
export function validateFieldValues(fields: FieldDef[], values: FieldValues): string | null {
  const radioChecked = new Map<string, number>();
  const radioRequired = new Map<string, FieldDef>();
  for (const f of fields) {
    const raw = values[f.id];
    const text = typeof raw === 'string' ? raw.trim() : '';
    switch (f.type) {
      case 'texto':
        if (f.required && !text) return `Complete ${name(f)}.`;
        if (text.length > 500) return `${name(f)} admite como mucho 500 caracteres.`;
        break;
      case 'numero': {
        if (!text) { if (f.required) return `Complete ${name(f)}.`; break; }
        if (!/^-?\d{1,12}([.,]\d{1,6})?$/.test(text)) return `${name(f)} debe ser un número.`;
        const n = Number(text.replace(',', '.'));
        if ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) return `${name(f)} debe estar entre ${f.min ?? '−∞'} y ${f.max ?? '∞'}.`;
        break;
      }
      case 'desplegable':
        if (f.required && !text) return `Elija una opción en ${name(f)}.`;
        if (text && !(f.options ?? []).includes(text)) return `${name(f)}: opción no válida.`;
        break;
      case 'checkbox':
        if (f.required && raw !== true) return `Debe marcar ${name(f)}.`;
        break;
      case 'radio':
        if (f.group) {
          if (f.required) radioRequired.set(f.group, f);
          if (raw === true) radioChecked.set(f.group, (radioChecked.get(f.group) ?? 0) + 1);
        }
        break;
    }
  }
  for (const [group, count] of radioChecked) if (count > 1) return `En el grupo ${group} solo se puede marcar una opción.`;
  for (const [group, f] of radioRequired) if (!radioChecked.get(group)) return `Elija una opción ${f.label ? `de ${name(f)}` : `del grupo ${group}`}.`;
  return null;
}

/** Elementos de valor (no firmas ni campos del sistema) para el servidor, con su `campoId`. */
export function buildValueElements(fields: FieldDef[], values: FieldValues): SignatureElement[] {
  const out: SignatureElement[] = [];
  for (const f of fields) {
    if (isSignatureType(f.type) || isSystemType(f.type)) continue;
    const geometry = { x: f.x, y: f.y, width: f.width, height: f.height, pagina: f.page, campoId: f.id };
    const raw = values[f.id];
    if (f.type === 'checkbox' || f.type === 'radio') {
      out.push({ tipo: 'checkbox', valor: raw === true ? 'true' : 'false', ...geometry });
    } else {
      const text = typeof raw === 'string' ? raw.trim() : '';
      if (text) out.push({ tipo: 'texto', valor: text, ...geometry });
    }
  }
  return out;
}

/** Marca una opción de un grupo y desmarca las demás. */
export function selectRadio(fields: FieldDef[], values: FieldValues, chosen: FieldDef): FieldValues {
  const next = { ...values };
  for (const f of fields) if (f.type === 'radio' && f.group === chosen.group) next[f.id] = f.id === chosen.id;
  return next;
}

/** Fecha que verá la tablet antes de firmar (la definitiva la pone el servidor). */
export function previewSignDate(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(now);
}
