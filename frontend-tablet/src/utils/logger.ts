import { db, LogEntry } from '../lib/db';

// Límites del servidor (M3): 100 entradas por envío y 2 KB por entrada
const MAX_BATCH = 100;
const MAX_MESSAGE_LENGTH = 500;
const MAX_BUFFER = 500;

/** Cabeceras de autenticación de la telemetría: token de dispositivo o sesión del profesional */
function telemetryCredentials() {
  return {
    tenantId: localStorage.getItem('current_tenant_id') ?? undefined,
    deviceToken: localStorage.getItem('device_token') ?? undefined,
    authToken: localStorage.getItem('auth_token') ?? undefined,
  };
}

export class Logger {
  private static buffer: LogEntry[] = [];
  private static flushInterval: ReturnType<typeof setInterval> | null = null;
  private static deviceId: string = localStorage.getItem('deviceId') || '';

  static init() {
    if (!Logger.deviceId) {
      Logger.deviceId = crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2);
      localStorage.setItem('deviceId', Logger.deviceId);
    }
    
    // Start flush interval (every 5 seconds)
    if (!Logger.flushInterval) {
      Logger.flushInterval = setInterval(Logger.flush, 5000);
      
      window.addEventListener('beforeunload', () => {
        Logger.flush();
      });
    }
  }

  /** Copia sin claves biométricas ni imágenes en Base64 (no modifica el objeto original). */
  private static sanitizePayload(payload: unknown): unknown {
    const forbiddenKeys = ['encryptedVector', 'signature', 'biometrics'];
    const clean = (node: unknown): unknown => {
      if (typeof node === 'string') return node.startsWith('data:image/') ? '[REDACTED]' : node;
      if (!node || typeof node !== 'object') return node;
      if (Array.isArray(node)) return node.map(clean);
      return Object.fromEntries(
        Object.entries(node).map(([key, value]) => [key, forbiddenKeys.includes(key) ? '[REDACTED]' : clean(value)])
      );
    };
    return clean(payload);
  }

  private static async log(level: 'INFO' | 'WARN' | 'ERROR', context: string, message: string, payload?: unknown) {
    // Initialize if not already
    if (!Logger.deviceId) Logger.init();

    // El payload solo se muestra en consola: el servidor no lo registra (M3)
    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      context: context.slice(0, 100),
      deviceId: Logger.deviceId,
      message: message.slice(0, MAX_MESSAGE_LENGTH),
    };
    const safePayload = Logger.sanitizePayload(payload);

    // Imprimir en consola para dev (siempre)
    if (level === 'INFO') console.info(`[${context}] ${message}`, safePayload || '');
    if (level === 'WARN') console.warn(`[${context}] ${message}`, safePayload || '');
    if (level === 'ERROR') console.error(`[${context}] ${message}`, safePayload || '');

    if (navigator.onLine) {
      Logger.buffer.push(entry);
      if (Logger.buffer.length > MAX_BUFFER) Logger.buffer.splice(0, Logger.buffer.length - MAX_BUFFER);
      // Flush if batch is large enough
      if (Logger.buffer.length >= 10) {
        Logger.flush();
      }
    } else {
      // Guardar en Dexie para sincronizar luego
      try {
        // El Service Worker no lee localStorage: departamento y tokens viajan con el log
        await db.offline_logs.add({ ...entry, ...telemetryCredentials() });
      } catch (err) {
        console.error('[Logger] Error saving log to IndexedDB:', err);
      }
    }
  }

  public static info(context: string, message: string, payload?: unknown) {
    Logger.log('INFO', context, message, payload);
  }

  public static warn(context: string, message: string, payload?: unknown) {
    Logger.log('WARN', context, message, payload);
  }

  public static error(context: string, message: string, payload?: unknown) {
    Logger.log('ERROR', context, message, payload);
  }

  private static async flush() {
    if (Logger.buffer.length === 0 || !navigator.onLine) return;

    const { tenantId, deviceToken, authToken } = telemetryCredentials();
    // Sin departamento ni credenciales el servidor lo rechazaría (401): se espera al login
    if (!tenantId || (!deviceToken && !authToken)) return;

    const logsToSend = Logger.buffer.slice(0, MAX_BATCH);
    Logger.buffer = Logger.buffer.slice(MAX_BATCH);

    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Tenant-Id': tenantId };
    if (deviceToken) headers['X-Device-Token'] = deviceToken;
    if (authToken) headers['Authorization'] = `Bearer ${authToken}`;

    try {
      const response = await fetch('/api/telemetry', {
        method: 'POST',
        headers,
        body: JSON.stringify(logsToSend)
      });

      // 5xx y 429 son transitorios; otro 4xx no se arregla reintentando y se descarta el lote
      if (response.status >= 500 || response.status === 429) {
        throw new Error('Telemetry endpoint rejected the logs');
      }
    } catch (err) {
      // Si falla, volver a encolar
      Logger.buffer = [...logsToSend, ...Logger.buffer].slice(0, MAX_BUFFER);
    }
  }
}
