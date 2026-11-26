// ============================================================================
// Niveles de evidencia (plan de evolución, A3)
// ============================================================================
// Réplica de backend/src/services/evidence-level.ts. El nivel que cuenta lo calcula
// el servidor; la tablet usa esta copia para avisar ANTES de enviar (pedir lápiz o
// justificación). Si cambian umbrales o la forma canónica, cambiar ambos lados.
// ============================================================================

import type { FieldCapture, PointerKind } from './capture';

export type EvidenceLevel = 'N1' | 'N2' | 'N3';
export const EVIDENCE_LEVELS: readonly EvidenceLevel[] = ['N1', 'N2', 'N3'];
export const levelRank = (level: EvidenceLevel): number => EVIDENCE_LEVELS.indexOf(level) + 1;

export type CaptureSource = 'web-pointer';

export interface EvidenceSummary {
  source: CaptureSource;
  pointerTypes: PointerKind[];
  sampleCount: number;
  sampleRateHz: number | null;
  pressureVaries: boolean;
  tiltAvailable: boolean;
}

export const N2_MIN_SAMPLE_RATE_HZ = 50;
export const N2_MIN_SAMPLES = 20;
export const JUSTIFICATION_MIN = 10;
export const JUSTIFICATION_MAX = 500;

export function classifyEvidence(s: EvidenceSummary): EvidenceLevel {
  const penOnly = s.pointerTypes.length === 1 && s.pointerTypes[0] === 'pen';
  if (penOnly && s.pressureVaries && s.sampleCount >= N2_MIN_SAMPLES && s.sampleRateHz !== null && s.sampleRateHz >= N2_MIN_SAMPLE_RATE_HZ) {
    return 'N2';
  }
  return 'N1';
}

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

/** Resumen de la captura de un campo (desde sus estadísticas medidas, A1). */
export function summarizeEvidence(capture: FieldCapture, source: CaptureSource = 'web-pointer'): EvidenceSummary {
  const { stats } = capture;
  return {
    source,
    pointerTypes: [...stats.pointerTypes],
    sampleCount: stats.sampleCount,
    sampleRateHz: stats.sampleRateHz,
    pressureVaries: stats.pressureVaries,
    tiltAvailable: stats.tiltAvailable,
  };
}

export const LEVEL_HINT: Record<EvidenceLevel, string> = {
  N1: 'firma con el dedo o con un lápiz sin presión',
  N2: 'firma con lápiz activo que mida la presión',
  N3: 'firma en un dispositivo de biometría dedicado',
};

/** Política de un campo de firma de la plantilla. */
export interface FieldEvidencePolicy {
  minEvidenceLevel?: EvidenceLevel;
  allowEvidenceOverride?: boolean;
}

export interface EvidenceShortfall {
  /** Posición de la firma (1, 2…). */
  field: number;
  level: EvidenceLevel | null;
  required: EvidenceLevel;
  allowOverride: boolean;
}

/** Firmas que no llegan al mínimo de su plantilla (vacío si todo cumple o no hay política). */
export function findShortfalls(policies: FieldEvidencePolicy[], summaries: Array<EvidenceSummary | null>): EvidenceShortfall[] {
  const out: EvidenceShortfall[] = [];
  policies.forEach((p, i) => {
    if (!p.minEvidenceLevel) return;
    const summary = summaries[i] ?? null;
    const level = summary ? classifyEvidence(summary) : null;
    if (level === null || levelRank(level) < levelRank(p.minEvidenceLevel)) {
      out.push({ field: i + 1, level, required: p.minEvidenceLevel, allowOverride: p.allowEvidenceOverride === true });
    }
  });
  return out;
}
