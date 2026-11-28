import { AppError } from '../errors';
import type { SignatureElement } from '../types/signature';
import { isDocSignerRole, type DocSignerRole, type ResolvedSlot } from './signer-slots';
import { config } from '../config-schema';

/**
 * Campos de las plantillas (plan de evolución, tarea B2).
 *
 *  firma, iniciales      → trazo manuscrito del firmante de su rol (al motor como 'firma')
 *  texto, numero         → los escribe el profesional (al motor como 'texto')
 *  desplegable           → una opción de `options` (al motor como 'texto')
 *  fecha                 → la pone el SERVIDOR al firmar (no la tablet)
 *  nombre                → el SERVIDOR pone el nombre del firmante de su rol (identificación de B1)
 *  checkbox              → casilla; con `required`, debe marcarse (p. ej. «he leído…»)
 *  radio                 → opción de un grupo (`group`, `value`): como mucho una marcada; `required` en el grupo
 *
 * Con plantilla, la geometría y la página de cada campo salen de la PLANTILLA, no de la tablet: el cliente solo
 * aporta valores, y no puede estampar nada fuera de los campos previstos.
 * Réplica de los tipos y reglas en frontend-tablet/src/features/signatures/fields.ts.
 */

export const FIELD_TYPES = ['firma', 'iniciales', 'texto', 'numero', 'fecha', 'nombre', 'checkbox', 'radio', 'desplegable'] as const;
export type FieldType = typeof FIELD_TYPES[number];
export const SIGNATURE_FIELD_TYPES: readonly FieldType[] = ['firma', 'iniciales'];
export const isSignatureFieldType = (t: unknown): boolean => SIGNATURE_FIELD_TYPES.includes(t as FieldType);
/** B3: campos que rellena una persona en la tablet (admiten `filledBy`). */
export const VALUE_FIELD_TYPES: readonly FieldType[] = ['texto', 'numero', 'checkbox', 'radio', 'desplegable'];

export interface TemplateField {
  id: string;
  type: FieldType;
  x: number;
  y: number;
  width: number;
  height: number;
  page: number;
  label?: string;
  required?: boolean;
  signerRole?: DocSignerRole;
  /** B3 (campos de valor): quién lo rellena en la tablet; sin él, el profesional. */
  filledBy?: DocSignerRole;
  options?: string[];
  group?: string;
  value?: string;
  min?: number;
  max?: number;
}

const MAX_TEXT = 500;
const MAX_OPTIONS = 50;
const MAX_OPTION = 100;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Campos de la plantilla (solo los bien formados; la validación estricta es validateTemplateFields). */
export function parseTemplateFields(schemaJson: string | null | undefined): TemplateField[] {
  let parsed: unknown;
  try {
    parsed = schemaJson ? JSON.parse(schemaJson) : [];
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((el): el is TemplateField =>
    !!el && typeof el === 'object' && typeof (el as TemplateField).id === 'string'
    && (FIELD_TYPES as readonly string[]).includes((el as TemplateField).type));
}

/** Validación al guardar la plantilla. Devuelve el motivo o null. */
export function validateTemplateFields(schemaJson: unknown): string | null {
  if (typeof schemaJson !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(schemaJson);
  } catch {
    return null; // lo informa validateTemplatePolicies
  }
  if (!Array.isArray(parsed)) return 'El schemaJson debe ser una lista de campos.';
  const ids = new Set<string>();
  const radioGroups = new Map<string, Set<string>>();
  for (const raw of parsed) {
    if (!raw || typeof raw !== 'object') return 'Hay un campo vacío en la plantilla.';
    const f = raw as Record<string, unknown>;
    if (typeof f.id !== 'string' || !/^[\w-]{1,100}$/.test(f.id)) return 'Cada campo necesita un identificador válido.';
    if (ids.has(f.id)) return `Identificador de campo repetido: ${f.id}.`;
    ids.add(f.id);
    if (!(FIELD_TYPES as readonly unknown[]).includes(f.type)) return `Tipo de campo no válido: ${String(f.type)}.`;
    if (![f.x, f.y, f.width, f.height].every(isNum) || (f.width as number) <= 0 || (f.height as number) <= 0) return `Campo ${f.id}: posición o tamaño no válidos.`;
    if (!Number.isInteger(f.page) || (f.page as number) < 1) return `Campo ${f.id}: página no válida.`;
    if (f.required !== undefined && typeof f.required !== 'boolean') return `Campo ${f.id}: «obligatorio» debe ser verdadero o falso.`;
    if (f.label !== undefined && (typeof f.label !== 'string' || f.label.length > 100)) return `Campo ${f.id}: etiqueta no válida.`;
    if (f.type === 'nombre' && !isDocSignerRole(f.signerRole)) return `Campo ${f.id}: indique de qué firmante es el nombre.`;
    // B3: quién rellena el campo en la tablet (por defecto, el profesional)
    if (f.filledBy !== undefined && (!VALUE_FIELD_TYPES.includes(f.type as FieldType) || !isDocSignerRole(f.filledBy))) {
      return `Campo ${f.id}: «lo rellena» no es válido.`;
    }
    if (f.type === 'desplegable') {
      const ok = Array.isArray(f.options) && f.options.length > 0 && f.options.length <= MAX_OPTIONS
        && f.options.every(o => typeof o === 'string' && o.trim().length > 0 && o.length <= MAX_OPTION);
      if (!ok) return `Campo ${f.id}: el desplegable necesita entre 1 y ${MAX_OPTIONS} opciones.`;
    }
    if (f.type === 'radio') {
      if (typeof f.group !== 'string' || !/^[\w-]{1,100}$/.test(f.group)) return `Campo ${f.id}: la opción necesita un grupo.`;
      if (typeof f.value !== 'string' || f.value.trim() === '' || f.value.length > MAX_OPTION) return `Campo ${f.id}: la opción necesita un valor.`;
      const values = radioGroups.get(f.group) ?? new Set<string>();
      if (values.has(f.value)) return `Grupo ${f.group}: hay dos opciones con el valor «${f.value}».`;
      values.add(f.value);
      radioGroups.set(f.group, values);
    }
    if (f.type === 'numero') {
      if ((f.min !== undefined && !isNum(f.min)) || (f.max !== undefined && !isNum(f.max))) return `Campo ${f.id}: mínimo o máximo no válidos.`;
      if (isNum(f.min) && isNum(f.max) && f.min > f.max) return `Campo ${f.id}: el mínimo es mayor que el máximo.`;
    }
  }
  return null;
}

/** Fecha que se estampa en los campos `fecha` (zona del centro: DISPLAY_TIMEZONE, por defecto Europe/Madrid). */
export function formatSignDate(now: Date, timeZone = config.displayTimezone): string {
  return new Intl.DateTimeFormat('es-ES', { timeZone, day: '2-digit', month: '2-digit', year: 'numeric' }).format(now);
}

const fieldError = (message: string, code = 'FIELD_INVALID') => new AppError(message, 422, code);
const fieldName = (f: TemplateField) => (f.label ? `«${f.label}»` : `el campo ${f.id}`);
const isTrue = (v: unknown) => typeof v === 'string' && ['true', '1', 'yes', 'sí', 'si', 'x'].includes(v.toLowerCase());

export interface ComposeContext {
  now: Date;
  /** Firmantes resueltos (B1), para los campos `nombre`. */
  signers: ResolvedSlot[];
  /** Nombre del profesional de la sesión. */
  professionalName: string | null;
  /** B4: consentimiento denegado: los campos obligatorios (p. ej. «Acepto») dejan de exigirse. */
  consentRejected?: boolean;
}

/**
 * Elementos que se envían al motor. Sin plantilla, o con una tablet anterior a B2 (elementos sin `campoId`),
 * se devuelven tal cual. Con plantilla: geometría de la plantilla, valores validados por tipo, campos
 * obligatorios exigidos y fecha/nombres puestos por el servidor. Las firmas conservan su orden de envío.
 */
export function composeEngineElements(schemaJson: string | null | undefined, submitted: SignatureElement[], ctx: ComposeContext): SignatureElement[] {
  const fields = parseTemplateFields(schemaJson);
  const withIds = submitted.filter(el => typeof el.campoId === 'string');
  // B4: con la negativa puede no haber ninguna firma, pero la fecha y los nombres se siguen poniendo
  if (fields.length === 0 || (withIds.length === 0 && !(ctx.consentRejected && submitted.length === 0))) return submitted;
  const required = (f: TemplateField) => f.required === true && !ctx.consentRejected;
  if (withIds.length !== submitted.length) {
    throw new AppError('Todos los elementos deben indicar su campo de la plantilla.', 400, 'SIGNATURE_FIELD_REQUIRED');
  }

  const byId = new Map(fields.map(f => [f.id, f]));
  const values = new Map<string, SignatureElement>();
  for (const el of submitted) {
    const field = byId.get(el.campoId as string);
    if (!field) throw fieldError('Se ha enviado un valor para un campo que no existe en la plantilla.', 'SIGNATURE_FIELD_UNKNOWN');
    if (values.has(field.id)) throw fieldError(`Se ha enviado dos veces ${fieldName(field)}.`, 'SIGNATURE_FIELD_UNKNOWN');
    if ((el.tipo === 'firma') !== isSignatureFieldType(field.type)) throw fieldError(`${fieldName(field)} no admite ese tipo de valor.`);
    if (field.type === 'fecha' || field.type === 'nombre') throw fieldError(`${fieldName(field)} lo rellena el sistema.`);
    values.set(field.id, el);
  }

  const geometry = (f: TemplateField) => ({ x: f.x, y: f.y, width: f.width, height: f.height, pagina: f.page, campoId: f.id });
  const out: SignatureElement[] = [];

  // Firmas e iniciales, en el orden en que llegaron (las posiciones cruzan con la hoja de evidencias)
  for (const el of submitted) {
    const field = byId.get(el.campoId as string) as TemplateField;
    if (isSignatureFieldType(field.type)) out.push({ tipo: 'firma', valor: el.valor, ...geometry(field) });
  }

  const radioChecked = new Map<string, number>();
  const radioRequired = new Set<string>();
  for (const f of fields) {
    if (isSignatureFieldType(f.type)) continue;
    const raw = values.get(f.id)?.valor;
    const text = typeof raw === 'string' ? raw.trim() : '';

    switch (f.type) {
      case 'texto': {
        if (!text) { if (required(f)) throw fieldError(`Complete ${fieldName(f)}.`, 'FIELD_REQUIRED'); break; }
        if (text.length > MAX_TEXT) throw fieldError(`${fieldName(f)} admite como mucho ${MAX_TEXT} caracteres.`);
        out.push({ tipo: 'texto', valor: text, ...geometry(f) });
        break;
      }
      case 'numero': {
        if (!text) { if (required(f)) throw fieldError(`Complete ${fieldName(f)}.`, 'FIELD_REQUIRED'); break; }
        if (!/^-?\d{1,12}([.,]\d{1,6})?$/.test(text)) throw fieldError(`${fieldName(f)} debe ser un número.`);
        const n = Number(text.replace(',', '.'));
        if ((isNum(f.min) && n < f.min) || (isNum(f.max) && n > f.max)) {
          throw fieldError(`${fieldName(f)} debe estar entre ${f.min ?? '−∞'} y ${f.max ?? '∞'}.`);
        }
        out.push({ tipo: 'texto', valor: text, ...geometry(f) });
        break;
      }
      case 'desplegable': {
        if (!text) { if (required(f)) throw fieldError(`Elija una opción en ${fieldName(f)}.`, 'FIELD_REQUIRED'); break; }
        if (!(f.options ?? []).includes(text)) throw fieldError(`${fieldName(f)}: la opción no existe en la plantilla.`);
        out.push({ tipo: 'texto', valor: text, ...geometry(f) });
        break;
      }
      case 'checkbox': {
        const checked = isTrue(raw);
        if (required(f) && !checked) throw fieldError(`Debe marcar ${fieldName(f)}.`, 'FIELD_REQUIRED');
        out.push({ tipo: 'checkbox', valor: checked ? 'true' : 'false', ...geometry(f) });
        break;
      }
      case 'radio': {
        const checked = isTrue(raw);
        const group = f.group as string;
        if (required(f)) radioRequired.add(group);
        if (checked) radioChecked.set(group, (radioChecked.get(group) ?? 0) + 1);
        out.push({ tipo: 'checkbox', valor: checked ? 'true' : 'false', ...geometry(f) });
        break;
      }
      case 'fecha': {
        out.push({ tipo: 'texto', valor: formatSignDate(ctx.now), ...geometry(f) });
        break;
      }
      case 'nombre': {
        const slot = ctx.signers.find(s => s.role === f.signerRole && s.status === 'SIGNED');
        const name = slot?.role === 'PROFESSIONAL' ? ctx.professionalName : slot?.identity?.name;
        if (name) out.push({ tipo: 'texto', valor: name, ...geometry(f) });
        break;
      }
    }
  }

  for (const [group, count] of radioChecked) {
    if (count > 1) throw fieldError(`En el grupo ${group} solo se puede marcar una opción.`);
  }
  for (const group of radioRequired) {
    if (!radioChecked.get(group)) throw fieldError(`Elija una opción del grupo ${group}.`, 'FIELD_REQUIRED');
  }
  return out;
}
