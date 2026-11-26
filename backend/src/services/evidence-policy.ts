import { AppError } from '../errors';
import { classifyEvidence, isEvidenceLevel, levelRank, LEVEL_LABEL, type EvidenceLevel, type EvidenceSummary } from './evidence-level';

/**
 * Política de evidencia por plantilla (plan de evolución, tarea A3).
 *
 * Cada elemento `firma` del `schemaJson` de la plantilla puede llevar:
 *   minEvidenceLevel?: 'N1' | 'N2' | 'N3'   nivel mínimo exigido a esa firma
 *   allowEvidenceOverride?: boolean          si se admite firmar por debajo con justificación auditada
 * Sin `minEvidenceLevel` no se exige nada (comportamiento anterior a A3).
 */

export interface FieldPolicy {
  /** Id del campo en la plantilla (null si el elemento no tiene id). */
  fieldId: string | null;
  minEvidenceLevel: EvidenceLevel | null;
  allowOverride: boolean;
}

/**
 * B1: políticas de las firmas ENVIADAS, en su orden, buscadas por id de campo (un firmante opcional puede no
 * haber firmado, así que ya no se puede alinear por posición). Sin ids (cliente anterior), por posición.
 */
export function alignPolicies(policies: FieldPolicy[], firmaFieldIds: Array<string | undefined>): FieldPolicy[] {
  if (!firmaFieldIds.every((id): id is string => typeof id === 'string')) return policies;
  const byId = new Map(policies.map(p => [p.fieldId, p]));
  return firmaFieldIds.map(id => byId.get(id) ?? { fieldId: id, minEvidenceLevel: null, allowOverride: false });
}

export const JUSTIFICATION_MIN = 10;
export const JUSTIFICATION_MAX = 500;

/** Políticas de los campos de firma de la plantilla, en el orden del schema (el mismo que usa la tablet). */
export function parseFieldPolicies(schemaJson: string | null | undefined): FieldPolicy[] {
  if (!schemaJson) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(schemaJson);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((el): el is Record<string, unknown> => !!el && typeof el === 'object' && ['firma', 'iniciales'].includes((el as Record<string, unknown>).type as string))
    .map(el => ({
      fieldId: el.id === undefined || el.id === null ? null : String(el.id),
      minEvidenceLevel: isEvidenceLevel(el.minEvidenceLevel) ? el.minEvidenceLevel : null,
      allowOverride: el.allowEvidenceOverride === true,
    }));
}

/**
 * Valida los campos de política al guardar una plantilla. Devuelve un mensaje de error o null.
 * (El resto del schema no se valida aquí.)
 */
export function validateTemplatePolicies(schemaJson: unknown): string | null {
  if (typeof schemaJson !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(schemaJson);
  } catch {
    return 'El schemaJson no es un JSON válido.';
  }
  if (!Array.isArray(parsed)) return null;
  for (const el of parsed) {
    if (!el || typeof el !== 'object') continue;
    const e = el as Record<string, unknown>;
    if (e.minEvidenceLevel !== undefined && e.minEvidenceLevel !== null && !isEvidenceLevel(e.minEvidenceLevel)) {
      return 'Nivel mínimo de evidencia no válido: use N1, N2 o N3.';
    }
    if (e.allowEvidenceOverride !== undefined && typeof e.allowEvidenceOverride !== 'boolean') {
      return 'allowEvidenceOverride debe ser verdadero o falso.';
    }
    if ((e.minEvidenceLevel !== undefined || e.allowEvidenceOverride !== undefined) && e.type !== 'firma' && e.type !== 'iniciales') {
      return 'Solo los campos de firma pueden tener nivel mínimo de evidencia.';
    }
  }
  return null;
}

/** Justificación saneada (sin caracteres de control) o null si no hay. */
export function normalizeJustification(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex -- se quitan a propósito los caracteres de control
  const clean = value.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > 0 ? clean : null;
}

export interface FieldEvidence {
  /** Posición de la firma (1, 2…) en el documento. */
  field: number;
  level: EvidenceLevel | null;
  required: EvidenceLevel | null;
  summary: EvidenceSummary | null;
}

export interface EvidenceDecision {
  fields: FieldEvidence[];
  /** Presente si se firmó por debajo del mínimo con justificación. */
  override: { fields: number[]; reason: string } | null;
}

/**
 * Calcula el nivel de cada firma y aplica la política de la plantilla.
 * @param signatureCount número de elementos `firma` enviados
 * @param evidence resúmenes del binding (null si no hay vector o es un sobre v1)
 * Lanza 422 EVIDENCE_LEVEL_INSUFFICIENT si alguna firma no llega y no se puede (o no se quiso) justificar.
 */
export function evaluateEvidence(
  policies: FieldPolicy[],
  signatureCount: number,
  evidence: EvidenceSummary[] | null,
  justification: unknown
): EvidenceDecision {
  const fields: FieldEvidence[] = Array.from({ length: signatureCount }, (_, i) => {
    const summary = evidence?.[i] ?? null;
    return { field: i + 1, level: summary ? classifyEvidence(summary) : null, required: null, summary };
  });

  const enforced = policies.some(p => p.minEvidenceLevel !== null);
  if (!enforced) return { fields, override: null };

  if (policies.length !== signatureCount) {
    throw new AppError(
      `La plantilla tiene ${policies.length} firma(s) con nivel mínimo y se enviaron ${signatureCount}. Vuelva a abrir el documento.`,
      422,
      'EVIDENCE_LEVEL_INSUFFICIENT'
    );
  }

  const shortfalls: Array<{ field: FieldEvidence; allowOverride: boolean }> = [];
  fields.forEach((f, i) => {
    f.required = policies[i].minEvidenceLevel;
    if (f.required && (f.level === null || levelRank(f.level) < levelRank(f.required))) {
      shortfalls.push({ field: f, allowOverride: policies[i].allowOverride });
    }
  });
  if (shortfalls.length === 0) return { fields, override: null };

  const detail = shortfalls
    .map(s => `firma ${s.field.field}: ${s.field.level ?? 'sin datos biométricos'} (exige ${LEVEL_LABEL[s.field.required as EvidenceLevel]})`)
    .join('; ');
  const reason = normalizeJustification(justification);
  const overridable = shortfalls.every(s => s.allowOverride);

  if (!overridable) {
    throw new AppError(`La captura no alcanza el nivel de evidencia exigido por la plantilla: ${detail}.`, 422, 'EVIDENCE_LEVEL_INSUFFICIENT');
  }
  if (!reason || reason.length < JUSTIFICATION_MIN || reason.length > JUSTIFICATION_MAX) {
    throw new AppError(
      `La captura no alcanza el nivel exigido (${detail}). Para firmar así indique una justificación de ${JUSTIFICATION_MIN} a ${JUSTIFICATION_MAX} caracteres.`,
      422,
      'EVIDENCE_JUSTIFICATION_REQUIRED'
    );
  }
  return { fields, override: { fields: shortfalls.map(s => s.field.field), reason } };
}
