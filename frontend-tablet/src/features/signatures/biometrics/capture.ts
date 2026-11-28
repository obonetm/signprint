// ============================================================================
// Captura biométrica de la firma (plan de evolución, tarea A1)
// ============================================================================
// Funciones puras (sin React ni DOM real) para convertir Pointer Events en un
// registro biométrico completo y medible:
//  - todas las muestras, incluidas las coalescidas que el navegador agrupa entre
//    dos `pointermove` (con getCoalescedEvents se recuperan; sin él se pierden);
//  - tipo de puntero (lápiz, dedo, ratón) por trazo;
//  - presión, inclinación, altitud/acimut y giro cuando el hardware los da;
//  - tiempo: época UTC del inicio + desplazamiento monotónico de cada muestra
//    (`event.timeStamp`, también el de cada evento coalescido);
//  - perfil del dispositivo y estadísticas medidas (frecuencia real de muestreo,
//    si la presión varía de verdad), base de los niveles de evidencia (A3).
// El registro se cifra entero en la tablet (lib/crypto.ts); el servidor no lo lee.
// ============================================================================

export type PointerKind = 'pen' | 'touch' | 'mouse' | 'unknown';

/** Orden de los canales de cada muestra (tupla compacta: ~50 bytes por muestra en JSON). */
export const SAMPLE_CHANNELS = ['t', 'x', 'y', 'p', 'tiltX', 'tiltY', 'altitude', 'azimuth', 'twist'] as const;

/**
 * Una muestra: [t, x, y, p, tiltX, tiltY, altitude, azimuth, twist]
 * - t: ms desde el inicio de la captura (monotónico, resolución sub-ms)
 * - x, y: píxeles CSS desde la esquina superior izquierda del lienzo
 * - p: presión 0..1 (ratón o dedo suelen dar 0 o 0.5 fijo)
 * - tiltX, tiltY: grados −90..90
 * - altitude, azimuth: radianes (Pointer Events nivel 3) o null si el navegador no los da
 * - twist: grados 0..359
 */
export type BiometricSample = [number, number, number, number, number, number, number | null, number | null, number];

export interface BiometricStroke {
  pointerType: PointerKind;
  samples: BiometricSample[];
}

/** Lo mínimo de un PointerEvent que se usa (permite tests sin DOM). */
export interface PointerEventLike {
  clientX: number;
  clientY: number;
  timeStamp: number;
  pressure: number;
  tiltX?: number;
  tiltY?: number;
  altitudeAngle?: number;
  azimuthAngle?: number;
  twist?: number;
  pointerType?: string;
  getCoalescedEvents?: () => PointerEventLike[];
}

export interface CanvasRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DeviceProfile {
  userAgent: string;
  platform: string | null;
  maxTouchPoints: number;
  devicePixelRatio: number;
  screen: { width: number; height: number } | null;
  /** Píxeles CSS por milímetro nominales (96 dpi CSS). El navegador no expone el tamaño físico real. */
  nominalPxPerMm: number;
}

export interface CaptureStats {
  strokeCount: number;
  sampleCount: number;
  durationMs: number;
  /** Frecuencia real medida (mediana de los intervalos entre muestras), o null si no hay datos suficientes. */
  sampleRateHz: number | null;
  pointerTypes: PointerKind[];
  /** true si la presión cambia de verdad (≥ 3 valores distintos y rango > 0.05): lápiz activo. */
  pressureVaries: boolean;
  pressureRange: [number, number] | null;
  tiltAvailable: boolean;
  /** true si se alcanzó MAX_SAMPLES_PER_FIELD y se dejaron de guardar muestras. */
  truncated: boolean;
}

/** Captura de un campo de firma (lo que devuelve el pad). */
export interface FieldCapture {
  /** Época UTC (ISO 8601) de la primera muestra. */
  startedAt: string;
  canvas: { width: number; height: number };
  channels: typeof SAMPLE_CHANNELS;
  strokes: BiometricStroke[];
  stats: CaptureStats;
}

/** Registro completo que se cifra y se incrusta en el PDF. */
export interface BiometricRecord {
  format: 'clinicsign-biometric-capture';
  version: 1;
  device: DeviceProfile;
  fields: Array<FieldCapture & { fieldId: string }>;
}

/**
 * Tope de muestras por campo: ~25 s de trazo continuo a 240 Hz (Apple Pencil) o ~100 s a 60 Hz.
 * Mantiene el sobre cifrado por debajo del límite del servidor (2 MB) con varios campos de firma.
 */
export const MAX_SAMPLES_PER_FIELD = 6000;

const CSS_PX_PER_MM = 96 / 25.4;

const round = (n: number, decimals: number): number => {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
};

const finiteOr = (n: number | undefined, fallback: number): number =>
  typeof n === 'number' && Number.isFinite(n) ? n : fallback;

const finiteOrNull = (n: number | undefined): number | null =>
  typeof n === 'number' && Number.isFinite(n) ? n : null;

export function normalizePointerType(type: string | undefined): PointerKind {
  return type === 'pen' || type === 'touch' || type === 'mouse' ? type : 'unknown';
}

/**
 * Eventos reales que componen un `pointermove`: los coalescidos si el navegador los da
 * (Chrome, Safari 18+, Firefox), o el propio evento si no.
 */
export function expandCoalesced(event: PointerEventLike): PointerEventLike[] {
  try {
    const coalesced = event.getCoalescedEvents?.();
    if (coalesced && coalesced.length > 0) return coalesced;
  } catch {
    // algunos navegadores lanzan si el evento no es de confianza: se usa el evento tal cual
  }
  return [event];
}

/** Convierte un evento en una muestra relativa al lienzo y al origen temporal de la captura. */
export function sampleFromEvent(event: PointerEventLike, rect: CanvasRect, originTimeStamp: number): BiometricSample {
  return [
    round(event.timeStamp - originTimeStamp, 2),
    round(event.clientX - rect.left, 2),
    round(event.clientY - rect.top, 2),
    round(finiteOr(event.pressure, 0), 4),
    round(finiteOr(event.tiltX, 0), 2),
    round(finiteOr(event.tiltY, 0), 2),
    finiteOrNull(event.altitudeAngle) === null ? null : round(event.altitudeAngle as number, 4),
    finiteOrNull(event.azimuthAngle) === null ? null : round(event.azimuthAngle as number, 4),
    round(finiteOr(event.twist, 0), 2),
  ];
}

/**
 * Rechazo de palma: con `penOnly` solo se acepta el lápiz; sin él, en cuanto se ha visto un lápiz
 * en este campo, se ignoran los toques (la mano apoyada sobre la pantalla).
 */
export function acceptsPointer(pointerType: PointerKind, opts: { penOnly?: boolean; penSeen?: boolean }): boolean {
  if (opts.penOnly) return pointerType === 'pen';
  if (opts.penSeen && pointerType === 'touch') return false;
  return true;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function computeStats(strokes: BiometricStroke[], truncated = false): CaptureStats {
  const all = strokes.flatMap(s => s.samples);
  const intervals: number[] = [];
  for (const stroke of strokes) {
    for (let i = 1; i < stroke.samples.length; i++) {
      const dt = stroke.samples[i][0] - stroke.samples[i - 1][0];
      if (dt > 0) intervals.push(dt);
    }
  }
  // Se necesitan unos cuantos intervalos para que la mediana signifique algo
  const medianInterval = intervals.length >= 5 ? median(intervals) : null;

  const pressures = all.map(s => s[3]).filter(p => p > 0);
  const distinctPressures = new Set(pressures.map(p => p.toFixed(3)));
  const pressureRange: [number, number] | null = pressures.length > 0
    ? [Math.min(...pressures), Math.max(...pressures)]
    : null;
  const pressureVaries = !!pressureRange && distinctPressures.size >= 3 && pressureRange[1] - pressureRange[0] > 0.05;

  const first = all.length > 0 ? Math.min(...all.map(s => s[0])) : 0;
  const last = all.length > 0 ? Math.max(...all.map(s => s[0])) : 0;

  return {
    strokeCount: strokes.length,
    sampleCount: all.length,
    durationMs: round(last - first, 2),
    sampleRateHz: medianInterval ? round(1000 / medianInterval, 1) : null,
    pointerTypes: [...new Set(strokes.map(s => s.pointerType))],
    pressureVaries,
    pressureRange: pressureRange ? [round(pressureRange[0], 4), round(pressureRange[1], 4)] : null,
    tiltAvailable: all.some(s => s[4] !== 0 || s[5] !== 0 || s[6] !== null),
    truncated,
  };
}

/** Época UTC (ISO) de un `event.timeStamp`. */
export function epochIso(timeStamp: number, timeOrigin: number = performance.timeOrigin): string {
  return new Date(timeOrigin + timeStamp).toISOString();
}

export function buildFieldCapture(
  strokes: BiometricStroke[],
  originTimeStamp: number,
  canvas: { width: number; height: number },
  truncated = false,
  timeOrigin?: number
): FieldCapture {
  return {
    startedAt: epochIso(originTimeStamp, timeOrigin),
    canvas: { width: round(canvas.width, 2), height: round(canvas.height, 2) },
    channels: SAMPLE_CHANNELS,
    strokes: strokes.map(s => ({ pointerType: s.pointerType, samples: s.samples.map(x => [...x] as BiometricSample) })),
    stats: computeStats(strokes, truncated),
  };
}

export function getDeviceProfile(): DeviceProfile {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const uaData = (nav as (Navigator & { userAgentData?: { platform?: string } }) | undefined)?.userAgentData;
  return {
    userAgent: nav?.userAgent ?? 'unknown',
    platform: uaData?.platform ?? nav?.platform ?? null,
    maxTouchPoints: nav?.maxTouchPoints ?? 0,
    devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
    screen: typeof screen !== 'undefined' ? { width: screen.width, height: screen.height } : null,
    nominalPxPerMm: round(CSS_PX_PER_MM, 4),
  };
}

export function buildBiometricRecord(
  fields: Array<{ fieldId: string; capture: FieldCapture }>,
  device: DeviceProfile = getDeviceProfile()
): BiometricRecord {
  return {
    format: 'clinicsign-biometric-capture',
    version: 1,
    device,
    fields: fields.map(({ fieldId, capture }) => ({ fieldId, ...capture })),
  };
}
