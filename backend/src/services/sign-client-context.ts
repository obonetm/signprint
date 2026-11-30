// ============================================================================
// T-07.3 / T-07.4 (PD-07): lo que la tablet declara al firmar, fuera del sobre biométrico
// ============================================================================
// - documentSha256: SHA-256 del PDF que la tablet descargó y mostró. Si el original del servidor ya no es ese (se
//   reemplazó mientras la tablet estaba sin conexión), la firma se rechaza con 409 DOCUMENT_CHANGED.
// - deviceTime y clockSkewMs: hora de la tablet al firmar y desfase medido respecto al servidor en la última conexión.
//   Es la «hora declarada»: va a las evidencias, pero la hora legal es la del sello de tiempo (PD-03).
// Todo es opcional (versiones anteriores de la tablet no lo envían); si viene, tiene que ser válido (400).
// ============================================================================

import { AppError } from '../errors';

const HEX64 = /^[0-9a-f]{64}$/;
/** Más de una semana de desfase no es un reloj desajustado: es un dato inválido. */
const MAX_DECLARED_SKEW_MS = 7 * 24 * 3600_000;

export interface SignClientContext {
  documentSha256: string | null;
  deviceTime: string | null;
  clockSkewMs: number | null;
  /** La firma llegó de la cola sin conexión (POST …/sign-sealed): lo decide el servidor, no la tablet. */
  offline: boolean;
}

export const EMPTY_CLIENT_CONTEXT: SignClientContext = { documentSha256: null, deviceTime: null, clockSkewMs: null, offline: false };

const invalid = (what: string) => new AppError(`${what} no es válido.`, 400, 'SIGN_CONTEXT_INVALID');

export function parseClientContext(raw: unknown): SignClientContext {
  if (raw === undefined || raw === null) return EMPTY_CLIENT_CONTEXT;
  if (typeof raw !== 'object') throw invalid('El contexto de la firma');
  const r = raw as Record<string, unknown>;

  let documentSha256: string | null = null;
  if (r.documentSha256 !== undefined && r.documentSha256 !== null) {
    if (typeof r.documentSha256 !== 'string' || !HEX64.test(r.documentSha256)) throw invalid('El hash del documento');
    documentSha256 = r.documentSha256;
  }

  let deviceTime: string | null = null;
  if (r.deviceTime !== undefined && r.deviceTime !== null) {
    const ms = typeof r.deviceTime === 'string' && r.deviceTime.length <= 40 ? Date.parse(r.deviceTime) : NaN;
    if (!Number.isFinite(ms)) throw invalid('La hora de la tablet');
    deviceTime = new Date(ms).toISOString();
  }

  let clockSkewMs: number | null = null;
  if (r.clockSkewMs !== undefined && r.clockSkewMs !== null) {
    if (typeof r.clockSkewMs !== 'number' || !Number.isInteger(r.clockSkewMs) || Math.abs(r.clockSkewMs) > MAX_DECLARED_SKEW_MS) {
      throw invalid('El desfase del reloj de la tablet');
    }
    clockSkewMs = r.clockSkewMs;
  }

  return { documentSha256, deviceTime, clockSkewMs, offline: r.offline === true };
}
