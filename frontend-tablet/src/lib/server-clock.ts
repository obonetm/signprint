// ============================================================================
// T-07.4 (PD-07): desfase del reloj de la tablet respecto al servidor
// ============================================================================
// En cada respuesta de la API se lee la cabecera Date del servidor y se guarda el desfase (servidor − tablet) y el
// momento del último contacto. Con más de 5 minutos de desfase la tablet no deja firmar sin conexión (la hora que
// declararía no sería fiable) y, sin contactar con el servidor en las últimas horas de la ventana, tampoco.
// La cabecera Date tiene resolución de 1 s: el desfase medido lleva ±1 s más la latencia, de sobra para 5 minutos.
// ============================================================================

const STORAGE_KEY = 'server_clock';

export interface ServerClockState {
  /** Hora del servidor menos hora de la tablet, en ms (positivo: la tablet va atrasada). */
  skewMs: number;
  /** Último contacto con el servidor, con el reloj de la tablet (ms epoch). */
  lastContactAt: number;
}

/** Guarda el desfase medido con la cabecera Date de una respuesta del servidor. Ignora cabeceras ausentes o inválidas. */
export function recordServerDate(dateHeader: unknown, localNow: number = Date.now()): void {
  if (typeof dateHeader !== 'string') return;
  const serverMs = Date.parse(dateHeader);
  if (!Number.isFinite(serverMs)) return;
  const state: ServerClockState = { skewMs: Math.round(serverMs - localNow), lastContactAt: localNow };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // almacenamiento lleno o bloqueado: no hay medida y la firma sin conexión quedará bloqueada
  }
}

/** Última medida, o null si la tablet nunca ha hablado con el servidor desde esta versión. */
export function serverClockState(): ServerClockState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) as Partial<ServerClockState> : null;
    if (parsed && Number.isFinite(parsed.skewMs) && Number.isFinite(parsed.lastContactAt)) {
      return { skewMs: parsed.skewMs as number, lastContactAt: parsed.lastContactAt as number };
    }
  } catch {
    // dato corrupto: como si no hubiera medida
  }
  return null;
}
