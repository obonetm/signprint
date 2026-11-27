/**
 * Cliente HTTP del motor PDF (python-pdf-engine). Único sitio con la URL, la clave X-Engine-Key, los tiempos
 * máximos y la clasificación de los fallos de red (AUDITORIA INT-1). Antes había cinco `fetch` escritos a mano en
 * cuatro servicios, con URL por defecto distinta (health usaba python-engine:8000; el resto, localhost:8000) y dos
 * mecanismos de timeout. Cada servicio decide después qué significa para él cada código de respuesta.
 */

/** Tiempos máximos (ms) por tipo de llamada. */
export const ENGINE_TIMEOUTS = {
  /** Sellado, validación de certificados y formulario de revocación. */
  default: 15_000,
  /** Comprobación de salud (no debe bloquear /api/health). */
  health: 3_000,
  /** Renovación del sello de archivo (B-LTA): validación y TSA, en el cron nocturno. */
  renewal: 60_000,
} as const;

/** Mensaje cuando el motor rechaza la clave (401): casi siempre, ENGINE_API_KEY distinta en backend y motor. */
export const ENGINE_KEY_REJECTED_MESSAGE = 'El motor PDF rechazó la clave de acceso (ENGINE_API_KEY distinta en backend y motor).';

/** URL base del motor. En Docker la fija docker-compose.yml; el valor por defecto es el del desarrollo local. */
export function engineUrl(): string {
  return (process.env.PYTHON_ENGINE_URL || 'http://localhost:8000').replace(/\/+$/, '');
}

/** El motor no ha respondido: `timeout` (superó el tiempo máximo) o `network` (conexión rechazada, DNS…). */
export class EngineUnreachableError extends Error {
  constructor(readonly kind: 'timeout' | 'network', cause: unknown) {
    super(kind === 'timeout' ? 'El motor PDF no respondió a tiempo.' : 'No se pudo conectar con el motor PDF.', { cause });
    this.name = 'EngineUnreachableError';
  }
}

export interface EngineRequest {
  method?: 'GET' | 'POST';
  body?: FormData | string;
  /** Cabeceras adicionales (p. ej. Content-Type para JSON). La clave del motor se añade siempre. */
  headers?: Record<string, string>;
  timeoutMs?: number;
}

/**
 * Llamada al motor con su clave y su tiempo máximo. Devuelve la respuesta tal cual (también los 4xx/5xx);
 * lanza EngineUnreachableError si no hay respuesta.
 */
export async function engineFetch(path: string, req: EngineRequest = {}): Promise<Response> {
  const key = process.env.ENGINE_API_KEY;
  try {
    return await fetch(`${engineUrl()}${path}`, {
      method: req.method ?? 'POST',
      body: req.body,
      headers: { ...req.headers, ...(key ? { 'X-Engine-Key': key } : {}) },
      signal: AbortSignal.timeout(req.timeoutMs ?? ENGINE_TIMEOUTS.default),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    throw new EngineUnreachableError(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network', error);
  }
}

/** ¿Es un PDF? Defensa ante una respuesta 200 que no lo es (proxy intermedio, motor antiguo, error HTML…). */
export function looksLikePdf(data: Buffer): boolean {
  return data.length > 4 && data.subarray(0, 4).toString('latin1') === '%PDF';
}
