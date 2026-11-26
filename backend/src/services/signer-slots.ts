import { AppError } from '../errors';
import type { EvidenceLevel } from './evidence-level';

/**
 * Firmantes de un documento (plan de evolución, tarea B1).
 *
 * Cada campo `firma` de la plantilla pertenece a un ROL (`signerRole`) y puede ser opcional (`signerOptional`).
 * Los campos del mismo rol forman un firmante («slot»), en el orden en que aparece el rol en la plantilla.
 * Sin plantilla, o si la plantilla no declara roles, hay un único firmante: el paciente.
 *
 * Cada firmante distinto del profesional se identifica: nombre, documento (DNI/NIE validados con su letra de
 * control) y cómo se le identificó; el representante legal indica además su relación con el paciente. El
 * profesional responsable es el de la sesión (autenticado con su PIN), no se teclea.
 *
 * Réplica en frontend-tablet/src/features/signatures/signers.ts (la tablet valida antes de enviar). Si cambian
 * los roles, tipos de documento o reglas, cambiar ambos.
 */

/** Tipos de campo con trazo manuscrito (B2). */
const SIGNATURE_TYPES: readonly string[] = ['firma', 'iniciales'];

export const DOC_SIGNER_ROLES =['PATIENT', 'REPRESENTATIVE', 'WITNESS', 'INTERPRETER', 'PROFESSIONAL'] as const;
export type DocSignerRole = typeof DOC_SIGNER_ROLES[number];
export const isDocSignerRole = (v: unknown): v is DocSignerRole => typeof v === 'string' && (DOC_SIGNER_ROLES as readonly string[]).includes(v);

export const SIGNER_ROLE_LABEL: Record<DocSignerRole, string> = {
  PATIENT: 'Paciente',
  REPRESENTATIVE: 'Representante legal',
  WITNESS: 'Testigo',
  INTERPRETER: 'Intérprete',
  PROFESSIONAL: 'Profesional responsable',
};

export const ID_TYPES = ['DNI', 'NIE', 'PASAPORTE', 'OTRO', 'NINGUNO'] as const;
export type IdType = typeof ID_TYPES[number];
/** Cómo se comprobó la identidad: documento presentado, conocido por el profesional, o sin verificar. */
export const ID_METHODS = ['DOCUMENTO', 'CONOCIDO', 'SIN_VERIFICAR'] as const;
export type IdMethod = typeof ID_METHODS[number];

export interface SlotDef {
  order: number;
  role: DocSignerRole;
  /** Ids de los campos de firma del rol. Vacío = sin plantilla: cualquier firma enviada es de este firmante. */
  fieldIds: string[];
  required: boolean;
}

export interface SignerIdentity {
  name: string;
  idType: IdType;
  idNumber: string | null;
  method: IdMethod;
  relation: string | null;
}

export interface ResolvedSlot extends SlotDef {
  status: 'SIGNED' | 'NOT_SIGNED';
  /** Posiciones (1, 2…) de sus firmas entre las firmas enviadas: cruzan con `fields` de la hoja de evidencias. */
  fieldNumbers: number[];
  /** Identidad declarada; null si no firmó o si es un cliente anterior a B1 con plantilla sin roles. */
  identity: SignerIdentity | null;
  /** Para el profesional: el operador autenticado. */
  operatorId: string | null;
  /** Nivel más bajo de sus firmas (A3), o null si no hay datos biométricos. */
  evidenceLevel: EvidenceLevel | null;
}

/** Firmantes que define la plantilla. `explicitRoles` = la plantilla declara roles (exige identificación). */
export function deriveSlots(schemaJson: string | null | undefined): { slots: SlotDef[]; explicitRoles: boolean } {
  let parsed: unknown = null;
  try {
    parsed = schemaJson ? JSON.parse(schemaJson) : null;
  } catch {
    parsed = null;
  }
  // B2: las iniciales también son trazo manuscrito del firmante de su rol
  const fields = Array.isArray(parsed)
    ? parsed.filter((el): el is Record<string, unknown> => !!el && typeof el === 'object' && SIGNATURE_TYPES.includes((el as Record<string, unknown>).type as string))
    : [];
  if (fields.length === 0) {
    // Sin plantilla (firma libre) o plantilla sin campos de firma: las firmas que lleguen son del paciente.
    // No obligatorio aquí: la tablet exige la firma libre, y una plantilla solo de texto no lleva firmas.
    return { slots: [{ order: 1, role: 'PATIENT', fieldIds: [], required: false }], explicitRoles: false };
  }

  const explicitRoles = fields.some(f => isDocSignerRole(f.signerRole));
  const byRole = new Map<DocSignerRole, { ids: string[]; optional: boolean[] }>();
  for (const f of fields) {
    const role: DocSignerRole = isDocSignerRole(f.signerRole) ? f.signerRole : 'PATIENT';
    const entry = byRole.get(role) ?? { ids: [], optional: [] };
    entry.ids.push(String(f.id));
    entry.optional.push(f.signerOptional === true);
    byRole.set(role, entry);
  }
  const slots = [...byRole.entries()].map(([role, e], i) => ({
    order: i + 1,
    role,
    fieldIds: e.ids,
    // Un firmante es opcional solo si TODOS sus campos lo son
    required: !e.optional.every(Boolean),
  }));
  return { slots, explicitRoles };
}

/** Validación de la plantilla al guardarla: roles y marca de opcional solo en firmas. Mensaje o null. */
export function validateTemplateSigners(schemaJson: unknown): string | null {
  if (typeof schemaJson !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(schemaJson);
  } catch {
    return null; // lo informa validateTemplatePolicies
  }
  if (!Array.isArray(parsed)) return null;
  for (const el of parsed) {
    if (!el || typeof el !== 'object') continue;
    const e = el as Record<string, unknown>;
    if (e.signerRole !== undefined && e.signerRole !== null && !isDocSignerRole(e.signerRole)) {
      return `Rol de firmante no válido: use ${DOC_SIGNER_ROLES.join(', ')}.`;
    }
    if (e.signerOptional !== undefined && typeof e.signerOptional !== 'boolean') {
      return 'signerOptional debe ser verdadero o falso.';
    }
    // El rol va en firmas e iniciales y, para saber de quién es el nombre, en los campos «nombre» (B2)
    if (e.signerRole !== undefined && !SIGNATURE_TYPES.includes(e.type as string) && e.type !== 'nombre') {
      return 'Solo las firmas, iniciales y campos de nombre tienen rol de firmante.';
    }
    if (e.signerOptional !== undefined && !SIGNATURE_TYPES.includes(e.type as string)) {
      return 'Solo las firmas e iniciales pueden ser opcionales por firmante.';
    }
  }
  return null;
}

const CONTROL_LETTERS = 'TRWAGMYFPDXBNJZSQVHLCKE';

/** DNI (8 cifras + letra) y NIE (X/Y/Z + 7 cifras + letra) con su letra de control. */
export function isValidSpanishId(type: 'DNI' | 'NIE', value: string): boolean {
  if (type === 'DNI') {
    if (!/^\d{8}[A-Z]$/.test(value)) return false;
    return CONTROL_LETTERS[Number(value.slice(0, 8)) % 23] === value[8];
  }
  if (!/^[XYZ]\d{7}[A-Z]$/.test(value)) return false;
  const digits = String('XYZ'.indexOf(value[0])) + value.slice(1, 8);
  return CONTROL_LETTERS[Number(digits) % 23] === value[8];
}

const invalid = (message: string) => new AppError(message, 422, 'SIGNER_IDENTITY_INVALID');
// eslint-disable-next-line no-control-regex -- se quitan a propósito los caracteres de control
const clean = (v: string) => v.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Identidad declarada para un firmante. Lanza 422 SIGNER_IDENTITY_INVALID con el motivo. */
export function parseIdentity(raw: unknown, role: DocSignerRole): SignerIdentity {
  const label = SIGNER_ROLE_LABEL[role];
  if (!raw || typeof raw !== 'object') throw invalid(`Faltan los datos de identificación de: ${label}.`);
  const r = raw as Record<string, unknown>;

  const name = typeof r.name === 'string' ? clean(r.name) : '';
  if (name.length < 2 || name.length > 120) throw invalid(`${label}: indique el nombre y apellidos (2 a 120 caracteres).`);

  const idType = r.idType;
  if (!(ID_TYPES as readonly unknown[]).includes(idType)) throw invalid(`${label}: tipo de documento no válido.`);
  const method = r.method;
  if (!(ID_METHODS as readonly unknown[]).includes(method)) throw invalid(`${label}: indique cómo se le ha identificado.`);

  let idNumber: string | null = null;
  if (idType !== 'NINGUNO') {
    idNumber = typeof r.idNumber === 'string' ? r.idNumber.toUpperCase().replace(/[\s.-]/g, '') : '';
    if ((idType === 'DNI' || idType === 'NIE') && !isValidSpanishId(idType, idNumber)) {
      throw invalid(`${label}: el ${idType} no es válido (compruebe números y letra).`);
    }
    if (idType === 'PASAPORTE' && !/^[A-Z0-9]{5,20}$/.test(idNumber)) throw invalid(`${label}: número de pasaporte no válido.`);
    if (idType === 'OTRO' && (idNumber.length < 1 || idNumber.length > 30)) throw invalid(`${label}: número de documento no válido.`);
  } else if (method === 'DOCUMENTO') {
    throw invalid(`${label}: si se identificó con un documento, indique cuál.`);
  }

  let relation: string | null = null;
  if (role === 'REPRESENTATIVE') {
    relation = typeof r.relation === 'string' ? clean(r.relation) : '';
    if (relation.length < 2 || relation.length > 60) throw invalid(`${label}: indique su relación con el paciente (p. ej. madre, tutor legal).`);
  }

  return { name, idType: idType as IdType, idNumber, method: method as IdMethod, relation };
}

/**
 * Asigna las firmas enviadas a los firmantes de la plantilla y valida su identificación.
 * @param firmaFieldIds `campoId` de cada elemento `firma` enviado, en orden (undefined en clientes anteriores a B1)
 * @param signersRaw `signers` del cuerpo: [{ role, name, idType, idNumber, method, relation }]
 * @param fieldLevels nivel de evidencia de cada firma enviada (A3), mismo orden
 */
export function resolveSigners(
  slotsDef: { slots: SlotDef[]; explicitRoles: boolean },
  firmaFieldIds: Array<string | undefined>,
  signersRaw: unknown,
  professionalOperatorId: string,
  fieldLevels: Array<EvidenceLevel | null> = [],
  /** B4: quien deniega el consentimiento. Los demás firmantes (salvo el profesional) dejan de ser obligatorios. */
  opts: { rejectingRole?: DocSignerRole } = {}
): ResolvedSlot[] {
  const { slots, explicitRoles } = slotsDef;
  const withIds = firmaFieldIds.every((id): id is string => typeof id === 'string');
  const anyIds = firmaFieldIds.some(id => typeof id === 'string');
  if (anyIds && !withIds) {
    throw new AppError('Todas las firmas deben indicar su campo.', 400, 'SIGNATURE_FIELD_REQUIRED');
  }
  const templated = slots.some(s => s.fieldIds.length > 0);
  // Firmas sin campo = tablet antigua. Sin ninguna firma (B4: negativa verbal) no hay nada que comprobar aquí
  if (templated && !anyIds && explicitRoles && firmaFieldIds.length > 0) {
    throw new AppError('La aplicación de la tablet está desactualizada: recárguela y vuelva a firmar.', 422, 'SIGNATURE_FIELD_REQUIRED');
  }
  if (templated && withIds) {
    const known = new Set(slots.flatMap(s => s.fieldIds));
    const unknown = (firmaFieldIds as string[]).find(id => !known.has(id));
    if (unknown) throw new AppError('Se ha enviado una firma en un campo que no existe en la plantilla.', 422, 'SIGNATURE_FIELD_UNKNOWN');
    if (new Set(firmaFieldIds).size !== firmaFieldIds.length) {
      throw new AppError('Hay dos firmas en el mismo campo.', 422, 'SIGNATURE_FIELD_UNKNOWN');
    }
  }

  const signers: unknown[] | undefined = Array.isArray(signersRaw) ? signersRaw : undefined;
  if (signersRaw !== undefined && signersRaw !== null && !signers) {
    throw new AppError('signers debe ser una lista.', 400, 'SIGNER_IDENTITY_INVALID');
  }
  const identityRequired = explicitRoles || signers !== undefined;

  return slots.flatMap((slot): ResolvedSlot[] => {
    // Posiciones (0-based) de las firmas enviadas que son de este firmante
    const positions = firmaFieldIds
      .map((id, i) => ({ id, i }))
      .filter(({ id }) => slot.fieldIds.length === 0 || !withIds || slot.fieldIds.includes(id as string))
      .map(({ i }) => i);
    // Cliente anterior a B1 con plantilla sin roles: un solo firmante, todas las firmas son suyas
    const signedAll = !templated || !withIds;
    const complete = signedAll ? positions.length > 0 : positions.length === slot.fieldIds.length;
    const label = SIGNER_ROLE_LABEL[slot.role];

    const rejecting = opts.rejectingRole !== undefined;
    if (positions.length === 0) {
      // B4: quien deniega sin firmar queda registrado (con su identificación) como no firmante
      if (rejecting && slot.role === opts.rejectingRole) {
        const raw = signers?.find(s => !!s && typeof s === 'object' && (s as Record<string, unknown>).role === slot.role);
        const identity = raw ? parseIdentity(raw, slot.role) : null;
        if (!identity && identityRequired) throw new AppError(`Indique la identificación de: ${label}.`, 422, 'SIGNER_IDENTITY_REQUIRED');
        return [{ ...slot, status: 'NOT_SIGNED' as const, fieldNumbers: [], identity, operatorId: null, evidenceLevel: null }];
      }
      if (slot.required && !(rejecting && slot.role !== 'PROFESSIONAL')) throw new AppError(`Falta la firma de: ${label}.`, 422, 'SIGNATURE_MISSING');
      // Documento sin firmas manuscritas (plantilla solo de texto): no hay firmante que registrar
      if (slot.fieldIds.length === 0) return [];
      return [{ ...slot, status: 'NOT_SIGNED' as const, fieldNumbers: [], identity: null, operatorId: null, evidenceLevel: null }];
    }
    if (!complete) throw new AppError(`La firma de ${label} está incompleta: firme todos sus campos.`, 422, 'SIGNATURE_MISSING');

    let identity: SignerIdentity | null = null;
    if (slot.role !== 'PROFESSIONAL') {
      const raw = signers?.find(s => !!s && typeof s === 'object' && (s as Record<string, unknown>).role === slot.role);
      if (raw) identity = parseIdentity(raw, slot.role);
      else if (identityRequired) throw new AppError(`Indique la identificación de: ${label}.`, 422, 'SIGNER_IDENTITY_REQUIRED');
    }

    const levels = positions.map(i => fieldLevels[i] ?? null);
    const evidenceLevel = levels.includes(null) ? null : (levels as EvidenceLevel[]).sort()[0] ?? null;
    return [{
      ...slot,
      status: 'SIGNED' as const,
      fieldNumbers: positions.map(i => i + 1),
      identity,
      operatorId: slot.role === 'PROFESSIONAL' ? professionalOperatorId : null,
      evidenceLevel,
    }];
  });
}

/** Número de documento enmascarado para la hoja de evidencias (minimización): solo los 4 últimos caracteres. */
export function maskId(idNumber: string | null): string | null {
  if (!idNumber) return null;
  return idNumber.length <= 4 ? '*'.repeat(idNumber.length) : `${'*'.repeat(idNumber.length - 4)}${idNumber.slice(-4)}`;
}
