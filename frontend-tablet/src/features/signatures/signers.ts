// ============================================================================
// Firmantes de un documento (plan de evolución, B1)
// ============================================================================
// Réplica de backend/src/services/signer-slots.ts: roles, agrupación de los campos
// de firma por rol y validación de la identificación. El servidor vuelve a validar.
// ============================================================================

export const DOC_SIGNER_ROLES = ['PATIENT', 'REPRESENTATIVE', 'WITNESS', 'INTERPRETER', 'PROFESSIONAL'] as const;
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
export const ID_TYPE_LABEL: Record<IdType, string> = { DNI: 'DNI', NIE: 'NIE', PASAPORTE: 'Pasaporte', OTRO: 'Otro documento', NINGUNO: 'Sin documento' };

export const ID_METHODS = ['DOCUMENTO', 'CONOCIDO', 'SIN_VERIFICAR'] as const;
export type IdMethod = typeof ID_METHODS[number];
export const ID_METHOD_LABEL: Record<IdMethod, string> = {
  DOCUMENTO: 'He comprobado su documento',
  CONOCIDO: 'Le conozco personalmente',
  SIN_VERIFICAR: 'No he podido verificar su identidad',
};

/** Campo de firma de la plantilla (lo que necesita la agrupación). */
export interface SignatureFieldDef {
  id: string;
  type: string;
  signerRole?: DocSignerRole;
  signerOptional?: boolean;
}

export interface SlotDef {
  order: number;
  role: DocSignerRole;
  fieldIds: string[];
  required: boolean;
}

export interface SignerIdentity {
  role: DocSignerRole;
  name: string;
  idType: IdType;
  idNumber: string;
  method: IdMethod;
  relation: string;
}

/** Firmantes de la plantilla en orden; sin campos de firma, un único firmante (paciente) para la firma libre. */
export function deriveSlots(fields: SignatureFieldDef[]): SlotDef[] {
  // B2: las iniciales también son trazo manuscrito del firmante de su rol
  const firmas = fields.filter(f => f.type === 'firma' || f.type === 'iniciales');
  if (firmas.length === 0) return [{ order: 1, role: 'PATIENT', fieldIds: [], required: true }];
  const byRole = new Map<DocSignerRole, { ids: string[]; optional: boolean[] }>();
  for (const f of firmas) {
    const role: DocSignerRole = isDocSignerRole(f.signerRole) ? f.signerRole : 'PATIENT';
    const entry = byRole.get(role) ?? { ids: [], optional: [] };
    entry.ids.push(f.id);
    entry.optional.push(f.signerOptional === true);
    byRole.set(role, entry);
  }
  return [...byRole.entries()].map(([role, e], i) => ({ order: i + 1, role, fieldIds: e.ids, required: !e.optional.every(Boolean) }));
}

const CONTROL_LETTERS = 'TRWAGMYFPDXBNJZSQVHLCKE';

export function isValidSpanishId(type: 'DNI' | 'NIE', value: string): boolean {
  if (type === 'DNI') {
    if (!/^\d{8}[A-Z]$/.test(value)) return false;
    return CONTROL_LETTERS[Number(value.slice(0, 8)) % 23] === value[8];
  }
  if (!/^[XYZ]\d{7}[A-Z]$/.test(value)) return false;
  return CONTROL_LETTERS[Number(String('XYZ'.indexOf(value[0])) + value.slice(1, 8)) % 23] === value[8];
}

export const normalizeIdNumber = (v: string) => v.toUpperCase().replace(/[\s.-]/g, '');

/** Mismo criterio que el servidor (parseIdentity). Devuelve el motivo o null si es válida. */
export function identityError(identity: SignerIdentity): string | null {
  const label = SIGNER_ROLE_LABEL[identity.role];
  const name = identity.name.replace(/\s+/g, ' ').trim();
  if (name.length < 2 || name.length > 120) return `${label}: indique el nombre y apellidos.`;
  if (identity.idType !== 'NINGUNO') {
    const n = normalizeIdNumber(identity.idNumber);
    if ((identity.idType === 'DNI' || identity.idType === 'NIE') && !isValidSpanishId(identity.idType, n)) {
      return `${label}: el ${identity.idType} no es válido (compruebe números y letra).`;
    }
    if (identity.idType === 'PASAPORTE' && !/^[A-Z0-9]{5,20}$/.test(n)) return `${label}: número de pasaporte no válido.`;
    if (identity.idType === 'OTRO' && (n.length < 1 || n.length > 30)) return `${label}: indique el número del documento.`;
  } else if (identity.method === 'DOCUMENTO') {
    return `${label}: si ha comprobado un documento, indique cuál.`;
  }
  if (identity.role === 'REPRESENTATIVE') {
    const rel = identity.relation.trim();
    if (rel.length < 2 || rel.length > 60) return `${label}: indique su relación con el paciente.`;
  }
  return null;
}

/** Cuerpo para el servidor (`signers`). */
export function toSignerPayload(identity: SignerIdentity) {
  return {
    role: identity.role,
    name: identity.name.replace(/\s+/g, ' ').trim(),
    idType: identity.idType,
    idNumber: identity.idType === 'NINGUNO' ? null : normalizeIdNumber(identity.idNumber),
    method: identity.method,
    relation: identity.role === 'REPRESENTATIVE' ? identity.relation.trim() : null,
  };
}

/** Identidad inicial del paciente con los datos que el servidor extrajo del PDF (el profesional los confirma). */
export function patientPrefill(extractedMetadata: string | null | undefined): Pick<SignerIdentity, 'name' | 'idType' | 'idNumber'> {
  let meta: Record<string, unknown> = {};
  try {
    meta = extractedMetadata ? JSON.parse(extractedMetadata) as Record<string, unknown> : {};
  } catch {
    meta = {};
  }
  const str = (k: string) => (typeof meta[k] === 'string' ? (meta[k] as string) : '');
  const name = [str('NOMBRE'), str('APELLIDO1'), str('APELLIDO2')].filter(Boolean).join(' ');
  const dni = normalizeIdNumber(str('DNI'));
  const idType: IdType = isValidSpanishId('DNI', dni) ? 'DNI' : isValidSpanishId('NIE', dni) ? 'NIE' : 'DNI';
  return { name, idType, idNumber: dni };
}
