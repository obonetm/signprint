import { randomUUID } from 'crypto';
import { logger } from './lib/logger';
import { requestContext } from './lib/request-context';
import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Gestión central de errores.
 *
 * Regla: al cliente SOLO llegan mensajes que escribimos nosotros para él (AppError, o errores con
 * `statusCode` creados por los servicios con un texto pensado para el usuario). Cualquier otro error
 * (Prisma, sistema de archivos, librerías, bugs) se registra en el servidor con una referencia y el
 * cliente recibe un mensaje genérico: nunca nombres de modelos, rutas, consultas ni trazas.
 */

export class AppError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 500,
    public readonly code?: string,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export interface HttpErrorBody {
  error: string;
  code?: string;
  details?: unknown;
  requestId?: string;
}

export const GENERIC_ERROR = 'Error interno del servidor. Si el problema persiste, contacte con IT indicando la referencia.';

const authoredStatus = (status: number) => (status >= 400 && status < 500) || [502, 503, 504].includes(status);

const prismaMessages: Record<string, [number, string]> = {
  P2002: [409, 'Ya existe un registro con esos datos.'],
  P2025: [404, 'El registro no existe.'],
  // PostgreSQL (PD-02): un identificador que no es un UUID válido no puede existir
  P2023: [404, 'El registro no existe.'],
  P2003: [409, 'No se puede completar la operación: hay datos relacionados.'],
  P2014: [409, 'No se puede completar la operación: hay datos relacionados.'],
  P2000: [400, 'Datos no válidos.'],
  P2006: [400, 'Datos no válidos.'],
  P2007: [400, 'Datos no válidos.'],
};

/** Traduce cualquier error a { status, body } seguro para el cliente. `unexpected` indica que hay que registrarlo. */
export function mapError(error: unknown, fallbackMessage?: string): { status: number; body: HttpErrorBody; unexpected: boolean } {
  // Forma laxa: los errores llegan de Prisma, Zod, Multer, body-parser o Node
  const err = (typeof error === 'object' && error !== null ? error : {}) as {
    name?: string; code?: string; message?: string; issues?: unknown; type?: unknown; status?: number; statusCode?: number;
  };
  const name: string = err.name ?? '';

  if (error instanceof AppError) {
    return { status: error.statusCode, body: { error: error.message, code: error.code, details: error.details }, unexpected: error.statusCode >= 500 };
  }

  if (name === 'ZodError' && Array.isArray(err.issues)) {
    const details = err.issues.map((i: { path?: PropertyKey[]; message?: string }) => ({ campo: (i.path ?? []).map(String).join('.'), mensaje: i.message }));
    return { status: 400, body: { error: 'Parámetros inválidos.', code: 'VALIDATION_ERROR', details }, unexpected: false };
  }

  if (name.startsWith('PrismaClient')) {
    if (name === 'PrismaClientKnownRequestError' && err.code && prismaMessages[err.code]) {
      const [status, message] = prismaMessages[err.code];
      return { status, body: { error: message }, unexpected: false };
    }
    if (name === 'PrismaClientValidationError') {
      return { status: 400, body: { error: 'Datos no válidos.' }, unexpected: false };   // sin el detalle de la consulta
    }
    return { status: 500, body: { error: fallbackMessage ?? GENERIC_ERROR }, unexpected: true };
  }

  if (name === 'MulterError') {
    return err.code === 'LIMIT_FILE_SIZE'
      ? { status: 413, body: { error: 'El archivo supera el tamaño máximo permitido.' }, unexpected: false }
      : { status: 400, body: { error: 'Archivo no válido.' }, unexpected: false };
  }

  // URL con codificación inválida (p. ej. /api/%): Express lo reporta con un mensaje en inglés que repite la entrada
  if (error instanceof URIError || /^Failed to decode param/.test(err?.message ?? '')) {
    return { status: 400, body: { error: 'URL no válida.' }, unexpected: false };
  }

  // body-parser / http-errors (JSON mal formado, cuerpo demasiado grande...)
  if (typeof err?.type === 'string' && typeof (err.status ?? err.statusCode) === 'number') {
    if (err.type === 'entity.parse.failed') return { status: 400, body: { error: 'El cuerpo de la petición no es JSON válido.' }, unexpected: false };
    if (err.type === 'entity.too.large') return { status: 413, body: { error: 'La petición es demasiado grande.' }, unexpected: false };
    if (/^(charset|encoding)\.unsupported$/.test(err.type)) return { status: 415, body: { error: 'Formato de petición no soportado.' }, unexpected: false };
    const status = err.status ?? err.statusCode ?? 400;
    return { status: status >= 400 && status < 500 ? status : 400, body: { error: 'Petición no válida.' }, unexpected: false };
  }

  // Errores de servicio con texto pensado para el usuario: Object.assign(new Error('...'), { statusCode })
  if (error instanceof Error && typeof err.statusCode === 'number' && authoredStatus(err.statusCode)) {
    return { status: err.statusCode, body: { error: error.message }, unexpected: err.statusCode >= 500 };
  }

  return { status: 500, body: { error: fallbackMessage ?? GENERIC_ERROR }, unexpected: true };
}

function respond(res: Response, req: Request | undefined, error: unknown, fallbackMessage?: string): void {
  const { status, body, unexpected } = mapError(error, fallbackMessage);
  const requestId = res.getHeader('X-Request-Id') as string | undefined;

  if (unexpected) {
    // El detalle real queda en el log del servidor, asociado a la referencia que ve el usuario
    logger.error({ err: error, requestId, method: req?.method, path: req?.originalUrl }, '[Error] Error no controlado');
    if (status >= 500 && requestId) body.requestId = requestId;
  }
  res.status(status).json(body);
}

/** Para los `catch` de los controladores: respuesta segura + registro del error real. */
export function sendError(res: Response, error: unknown, fallbackMessage?: string): void {
  respond(res, undefined, error, fallbackMessage);
}

/** Asigna una referencia a cada petición (cabecera X-Request-Id) para relacionar errores y logs. */
export const requestIdMiddleware: RequestHandler = (req, res, next) => {
  const id = randomUUID().slice(0, 8);
  req.requestId = id;
  res.setHeader('X-Request-Id', id);
  requestContext.run({ requestId: id }, next);
};

/** 404 en JSON para rutas /api inexistentes (antes: HTML de Express, o la petición se quedaba colgada). */
export const apiNotFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({ error: 'Recurso no encontrado.' });
};

/** Último middleware: ningún error llega al cliente sin pasar por mapError. */
export const errorHandler: ErrorRequestHandler = (error, req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  respond(res, req, error);
};
