import { describe, expect, it } from 'vitest';
import {
  acceptsPointer,
  buildBiometricRecord,
  buildFieldCapture,
  computeStats,
  epochIso,
  expandCoalesced,
  normalizePointerType,
  sampleFromEvent,
  SAMPLE_CHANNELS,
  type BiometricSample,
  type BiometricStroke,
  type PointerEventLike,
} from '../features/signatures/biometrics/capture';

const rect = { left: 100, top: 50, width: 400, height: 200 };

function ev(partial: Partial<PointerEventLike>): PointerEventLike {
  return { clientX: 0, clientY: 0, timeStamp: 0, pressure: 0, ...partial };
}

/** Trazo sintético de lápiz a 240 Hz con presión variable. */
function penStroke(n: number, startT = 0, hz = 240): BiometricStroke {
  const dt = 1000 / hz;
  return {
    pointerType: 'pen',
    samples: Array.from({ length: n }, (_, i): BiometricSample => [
      Math.round((startT + i * dt) * 100) / 100, i, i * 2, 0.2 + (i % 10) / 20, 15, -10, 1.1, 0.5, 0,
    ]),
  };
}

describe('captura biométrica (A1)', () => {
  it('recupera todas las muestras coalescidas de un pointermove', () => {
    const coalesced = [1, 2, 3, 4].map(i => ev({ clientX: i, timeStamp: i }));
    const move = ev({ clientX: 4, timeStamp: 4, getCoalescedEvents: () => coalesced });
    expect(expandCoalesced(move)).toHaveLength(4);
  });

  it('sin coalescidos (o si el navegador lanza) usa el propio evento', () => {
    const plain = ev({ clientX: 7 });
    expect(expandCoalesced(plain)).toEqual([plain]);
    expect(expandCoalesced(ev({ getCoalescedEvents: () => [] }))).toHaveLength(1);
    const throwing = ev({ getCoalescedEvents: () => { throw new Error('untrusted'); } });
    expect(expandCoalesced(throwing)).toEqual([throwing]);
  });

  it('la muestra es relativa al lienzo y al origen temporal, con todos los canales', () => {
    const sample = sampleFromEvent(
      ev({ clientX: 150.123, clientY: 80.5, timeStamp: 1012.3456, pressure: 0.73219, tiltX: 12.5, tiltY: -3, altitudeAngle: 1.23456, azimuthAngle: 2.5, twist: 90 }),
      rect,
      1000
    );
    expect(sample).toEqual([12.35, 50.12, 30.5, 0.7322, 12.5, -3, 1.2346, 2.5, 90]);
    expect(sample).toHaveLength(SAMPLE_CHANNELS.length);
  });

  it('sin altitud/acimut los deja a null y los valores no numéricos a 0', () => {
    const sample = sampleFromEvent(ev({ clientX: 100, clientY: 50, timeStamp: 5, pressure: NaN }), rect, 0);
    expect(sample).toEqual([5, 0, 0, 0, 0, 0, null, null, 0]);
  });

  it('normaliza el tipo de puntero', () => {
    expect(normalizePointerType('pen')).toBe('pen');
    expect(normalizePointerType('touch')).toBe('touch');
    expect(normalizePointerType('mouse')).toBe('mouse');
    expect(normalizePointerType('stylus')).toBe('unknown');
    expect(normalizePointerType(undefined)).toBe('unknown');
  });

  it('rechazo de palma: solo lápiz con penOnly; toques ignorados tras ver un lápiz', () => {
    expect(acceptsPointer('touch', { penOnly: true })).toBe(false);
    expect(acceptsPointer('mouse', { penOnly: true })).toBe(false);
    expect(acceptsPointer('pen', { penOnly: true })).toBe(true);
    expect(acceptsPointer('touch', {})).toBe(true);
    expect(acceptsPointer('touch', { penSeen: true })).toBe(false);
    expect(acceptsPointer('pen', { penSeen: true })).toBe(true);
  });

  it('mide la frecuencia de muestreo real y detecta presión variable de lápiz', () => {
    const stats = computeStats([penStroke(120), penStroke(60, 1000)]);
    expect(stats.strokeCount).toBe(2);
    expect(stats.sampleCount).toBe(180);
    expect(stats.sampleRateHz).toBeCloseTo(240, 0);
    expect(stats.pressureVaries).toBe(true);
    expect(stats.tiltAvailable).toBe(true);
    expect(stats.pointerTypes).toEqual(['pen']);
    expect(stats.truncated).toBe(false);
  });

  it('el dedo con presión fija (0.5) no cuenta como presión variable', () => {
    const finger: BiometricStroke = {
      pointerType: 'touch',
      samples: Array.from({ length: 50 }, (_, i): BiometricSample => [i * 16, i, i, 0.5, 0, 0, null, null, 0]),
    };
    const stats = computeStats([finger]);
    expect(stats.pressureVaries).toBe(false);
    expect(stats.tiltAvailable).toBe(false);
    expect(stats.sampleRateHz).toBeCloseTo(62.5, 1);
  });

  it('sin intervalos suficientes no inventa una frecuencia', () => {
    expect(computeStats([penStroke(3)]).sampleRateHz).toBeNull();
    expect(computeStats([]).sampleCount).toBe(0);
  });

  it('la captura del campo lleva la época UTC del inicio y una copia de las muestras', () => {
    const stroke = penStroke(10);
    const capture = buildFieldCapture([stroke], 500, { width: 400.004, height: 200 }, true, Date.UTC(2026, 10, 26, 9, 0, 0));
    expect(capture.startedAt).toBe('2026-11-26T09:00:00.500Z');
    expect(capture.canvas).toEqual({ width: 400, height: 200 });
    expect(capture.stats.truncated).toBe(true);
    stroke.samples[0][1] = 999; // modificar el original no altera la captura
    expect(capture.strokes[0].samples[0][1]).toBe(0);
  });

  it('epochIso suma el origen de tiempos de la página', () => {
    expect(epochIso(1500, 0)).toBe('1970-01-01T00:00:01.500Z');
  });

  it('el registro identifica formato, versión, dispositivo y campo', () => {
    const capture = buildFieldCapture([penStroke(20)], 0, { width: 400, height: 200 }, false, 0);
    const device = { userAgent: 'test', platform: 'iPadOS', maxTouchPoints: 5, devicePixelRatio: 2, screen: { width: 1024, height: 1366 }, nominalPxPerMm: 3.7795 };
    const record = buildBiometricRecord([{ fieldId: 'firma-paciente', capture }], device);
    expect(record).toMatchObject({ format: 'clinicsign-biometric-capture', version: 1, device });
    expect(record.fields[0].fieldId).toBe('firma-paciente');
    expect(record.fields[0].channels).toEqual(SAMPLE_CHANNELS);
  });

  it('el tamaño serializado se mantiene compacto (~50 bytes por muestra)', () => {
    const capture = buildFieldCapture([penStroke(6000)], 0, { width: 400, height: 200 }, false, 0);
    const bytes = JSON.stringify(buildBiometricRecord([{ fieldId: 'f', capture }])).length;
    expect(bytes / 6000).toBeLessThan(70);
  });
});
