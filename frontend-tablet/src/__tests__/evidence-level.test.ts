import { describe, expect, it } from 'vitest';
import { buildFieldCapture, type BiometricSample, type BiometricStroke } from '../features/signatures/biometrics/capture';
import { classifyEvidence, evidenceLine, findShortfalls, summarizeEvidence, type EvidenceSummary } from '../features/signatures/biometrics/evidence';
import { requiresPen } from '../features/signatures/components/DocumentOverlayLayer';

const PEN: EvidenceSummary = { source: 'web-pointer', pointerTypes: ['pen'], sampleCount: 240, sampleRateHz: 240, pressureVaries: true, tiltAvailable: true };
const FINGER: EvidenceSummary = { source: 'web-pointer', pointerTypes: ['touch'], sampleCount: 120, sampleRateHz: 62.5, pressureVaries: false, tiltAvailable: false };

describe('niveles de evidencia en la tablet (A3)', () => {
  it('mismo clasificador que el servidor (a3-evidence-level.test.ts)', () => {
    expect(classifyEvidence(PEN)).toBe('N2');
    for (const over of [{ pointerTypes: ['touch'] }, { pointerTypes: ['pen', 'touch'] }, { pressureVaries: false }, { sampleRateHz: 30 }, { sampleRateHz: null }, { sampleCount: 10 }] as Partial<EvidenceSummary>[]) {
      expect(classifyEvidence({ ...PEN, ...over })).toBe('N1');
    }
  });

  it('misma forma canónica que el servidor', () => {
    expect(evidenceLine(PEN)).toBe('web-pointer|pen|240|240|1|1');
    expect(evidenceLine({ ...FINGER, pointerTypes: ['touch', 'pen'], sampleRateHz: null })).toBe('web-pointer|pen+touch|120||0|0');
  });

  it('el resumen sale de las estadísticas medidas de la captura (A1)', () => {
    const stroke: BiometricStroke = {
      pointerType: 'pen',
      samples: Array.from({ length: 60 }, (_, i): BiometricSample => [Math.round(i * 416.67) / 100, i, i, 0.2 + (i % 10) / 20, 10, 5, null, null, 0]),
    };
    const summary = summarizeEvidence(buildFieldCapture([stroke], 0, { width: 300, height: 100 }, false, 0));
    expect(summary).toMatchObject({ source: 'web-pointer', pointerTypes: ['pen'], sampleCount: 60, pressureVaries: true, tiltAvailable: true });
    expect(summary.sampleRateHz).toBeGreaterThan(200);
    expect(classifyEvidence(summary)).toBe('N2');
  });

  it('detecta qué firmas no llegan al mínimo y si se pueden justificar', () => {
    const policies = [
      { minEvidenceLevel: 'N2' as const },
      { minEvidenceLevel: 'N2' as const, allowEvidenceOverride: true },
      {},
      { minEvidenceLevel: 'N1' as const },
    ];
    expect(findShortfalls(policies, [PEN, FINGER, FINGER, null])).toEqual([
      { field: 2, level: 'N1', required: 'N2', allowOverride: true },
      { field: 4, level: null, required: 'N1', allowOverride: false },
    ]);
    expect(findShortfalls([], [FINGER])).toEqual([]);
  });

  it('el lienzo exige lápiz solo si la firma pide N2+ y no admite justificación', () => {
    expect(requiresPen({ minEvidenceLevel: 'N2' })).toBe(true);
    expect(requiresPen({ minEvidenceLevel: 'N3' })).toBe(true);
    expect(requiresPen({ minEvidenceLevel: 'N2', allowEvidenceOverride: true })).toBe(false);
    expect(requiresPen({ minEvidenceLevel: 'N1' })).toBe(false);
    expect(requiresPen({})).toBe(false);
  });
});
