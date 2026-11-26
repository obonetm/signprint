import { AppError } from '../errors';

/**
 * Niveles de evidencia de una firma manuscrita (plan de evolución, tarea A3).
 *
 *  N1 · dedo, ratón o lápiz sin presión real en una tablet genérica
 *  N2 · solo lápiz activo, con presión que varía de verdad y frecuencia de muestreo suficiente
 *  N3 · dispositivo de biometría dedicado (pads USB, tablets EMR con SDK): fase C; hoy ninguna fuente lo alcanza
 *
 * El nivel lo calcula SIEMPRE el servidor a partir del resumen de la captura. Ese resumen viaja en el
 * binding del sobre (A2), que es AAD del cifrado: si no corresponde a las muestras reales, el custodio
 * lo detecta al descifrar (el registro cifrado contiene las mismas estadísticas calculadas en la tablet).
 *
 * Réplica en frontend-tablet/src/features/signatures/biometrics/evidence.ts (la tablet lo usa para avisar
 * antes de enviar). Si cambian los umbrales o la forma canónica, cambiar ambos (lo comprueban los tests).
 */

export type EvidenceLevel = 'N1' | 'N2' | 'N3';
export const EVIDENCE_LEVELS: readonly EvidenceLevel[] = ['N1', 'N2', 'N3'];
export const levelRank = (level: EvidenceLevel): number => EVIDENCE_LEVELS.indexOf(level) + 1;
export const isEvidenceLevel = (v: unknown): v is EvidenceLevel => typeof v === 'string' && (EVIDENCE_LEVELS as readonly string[]).includes(v);

export type CaptureSource = 'web-pointer';
export const CAPTURE_SOURCES: readonly CaptureSource[] = ['web-pointer'];

export type PointerKind = 'pen' | 'touch' | 'mouse' | 'unknown';
const POINTER_KINDS: readonly PointerKind[] = ['pen', 'touch', 'mouse', 'unknown'];

/** Resumen de la captura de un campo de firma (lo que necesita el clasificador). */
export interface EvidenceSummary {
  source: CaptureSource;
  pointerTypes: PointerKind[];
  sampleCount: number;
  sampleRateHz: number | null;
  pressureVaries: boolean;
  tiltAvailable: boolean;
}

/** Umbrales de N2: por debajo de esto un trazo de lápiz no aporta dinámica suficiente. */
export const N2_MIN_SAMPLE_RATE_HZ = 50;
export const N2_MIN_SAMPLES = 20;

export function classifyEvidence(s: EvidenceSummary): EvidenceLevel {
  const penOnly = s.pointerTypes.length === 1 && s.pointerTypes[0] === 'pen';
  if (penOnly && s.pressureVaries && s.sampleCount >= N2_MIN_SAMPLES && s.sampleRateHz !== null && s.sampleRateHz >= N2_MIN_SAMPLE_RATE_HZ) {
    return 'N2';
  }
  return 'N1';
}

/** Forma canónica de un resumen (entra en la AAD del binding). */
export function evidenceLine(s: EvidenceSummary): string {
  return [
    s.source,
    [...s.pointerTypes].sort().join('+'),
    String(s.sampleCount),
    s.sampleRateHz === null ? '' : String(s.sampleRateHz),
    s.pressureVaries ? '1' : '0',
    s.tiltAvailable ? '1' : '0',
  ].join('|');
}

/** Valida la forma de un resumen recibido. Lanza 400 si no es válido. */
export function parseEvidenceSummary(value: unknown): EvidenceSummary {
  const bad = () => new AppError('El resumen de la captura biométrica no es válido.', 400, 'INVALID_BIOMETRIC_BINDING');
  if (!value || typeof value !== 'object') throw bad();
  const v = value as Record<string, unknown>;
  if (!(CAPTURE_SOURCES as readonly unknown[]).includes(v.source)) throw bad();
  if (!Array.isArray(v.pointerTypes) || v.pointerTypes.length === 0 || v.pointerTypes.length > POINTER_KINDS.length
    || !v.pointerTypes.every(p => (POINTER_KINDS as readonly unknown[]).includes(p))
    || new Set(v.pointerTypes).size !== v.pointerTypes.length) throw bad();
  if (!Number.isInteger(v.sampleCount) || (v.sampleCount as number) < 1 || (v.sampleCount as number) > 1_000_000) throw bad();
  if (v.sampleRateHz !== null && !(typeof v.sampleRateHz === 'number' && Number.isFinite(v.sampleRateHz) && v.sampleRateHz > 0 && v.sampleRateHz < 10_000)) throw bad();
  if (typeof v.pressureVaries !== 'boolean' || typeof v.tiltAvailable !== 'boolean') throw bad();
  return {
    source: v.source as CaptureSource,
    pointerTypes: v.pointerTypes as PointerKind[],
    sampleCount: v.sampleCount as number,
    sampleRateHz: v.sampleRateHz as number | null,
    pressureVaries: v.pressureVaries,
    tiltAvailable: v.tiltAvailable,
  };
}

export const LEVEL_LABEL: Record<EvidenceLevel, string> = {
  N1: 'N1 (trazo sin presión: dedo o lápiz pasivo)',
  N2: 'N2 (lápiz activo con presión)',
  N3: 'N3 (dispositivo de biometría dedicado)',
};
