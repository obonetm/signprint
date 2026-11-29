import { Router, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { sharedRateLimitStore } from '../lib/redis';
import { logger } from '../lib/logger';
import { sendError } from '../errors';
import { requireDeviceOrUser } from '../middlewares/device-auth';
import { config } from '../config-schema';

const router = Router();

export const MAX_TELEMETRY_ENTRIES = 100;
export const MAX_TELEMETRY_ENTRY_BYTES = 2 * 1024;
const MAX_MESSAGE_LENGTH = 500;
const MAX_FIELD_LENGTH = 100;
const LEVELS = ['INFO', 'WARN', 'ERROR'] as const;

// Una tablet envía como mucho un lote cada pocos segundos; el límite solo frena abusos
const telemetryLimiter = rateLimit({
  store: sharedRateLimitStore('telemetry'), passOnStoreError: true,
  windowMs: 60 * 1000,
  max: config.telemetryRateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados envíos de telemetría desde esta dirección. Inténtelo más tarde.' },
});

/** Recorta a una línea de texto: el log nunca recibe objetos ni saltos de línea del cliente. */
function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  // eslint-disable-next-line no-control-regex -- se quitan a propósito los caracteres de control
  return value.replace(/[\r\n\t\u0000-\u001f\u007f]+/g, ' ').slice(0, max);
}

// La ruta ya pasa por resolveTenant (app.ts): el dispositivo o la sesión deben ser de ese departamento
router.post('/', telemetryLimiter, requireDeviceOrUser, (req: Request, res: Response) => {
  try {
    const logs = req.body;

    if (!Array.isArray(logs)) {
      return res.status(400).json({ error: 'Se esperaba un array de logs.' });
    }
    if (logs.length > MAX_TELEMETRY_ENTRIES) {
      return res.status(413).json({ error: `Como máximo ${MAX_TELEMETRY_ENTRIES} entradas por envío.` });
    }
    if (logs.some(entry => Buffer.byteLength(JSON.stringify(entry ?? null), 'utf8') > MAX_TELEMETRY_ENTRY_BYTES)) {
      return res.status(413).json({ error: `Cada entrada debe ocupar como máximo ${MAX_TELEMETRY_ENTRY_BYTES} bytes.` });
    }

    for (const entry of logs) {
      if (!entry || typeof entry !== 'object') continue;
      // Solo campos conocidos: el resto (payload incluido) se descarta
      const level = LEVELS.includes(entry.level) ? entry.level as typeof LEVELS[number] : 'INFO';
      const clientLog = {
        level,
        context: text(entry.context, MAX_FIELD_LENGTH),
        timestamp: text(entry.timestamp, 40),
        deviceId: text(entry.deviceId, MAX_FIELD_LENGTH),
        tenantId: req.tenantId,
        authKind: res.locals.authKind,
      };
      const message = text(entry.message, MAX_MESSAGE_LENGTH) || `Client ${level} Log`;

      if (level === 'ERROR') logger.error({ clientLog }, message);
      else if (level === 'WARN') logger.warn({ clientLog }, message);
      else logger.info({ clientLog }, message);
    }

    return res.status(200).json({ success: true, count: logs.length });
  } catch (error) {
    logger.error({ err: error }, 'Error procesando la telemetría del cliente');
    return sendError(res, error, 'Error procesando telemetría');
  }
});

export default router;
