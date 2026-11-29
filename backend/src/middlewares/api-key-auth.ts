import type { NextFunction, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { sharedRateLimitStore } from '../lib/redis';
import { runAsTenant } from '../lib/tenant-context';
import prisma from '../lib/prisma';
import { authenticateApiKey, type ApiScope } from '../services/api-key.service';
import { config } from '../config-schema';

/**
 * D1 · Autenticación de la API v1 con clave de departamento.
 * Cabecera `Authorization: Bearer clinicsign_…` o `X-Api-Key: clinicsign_…`. La clave fija el departamento: aquí no
 * cuenta X-Tenant-Id. Errores en el formato de la API v1: { error: { code, message } }.
 */

export function apiError(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: { code, message } });
}

function presentedKey(req: Request): string | undefined {
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) return auth.slice(7).trim();
  const header = req.headers['x-api-key'];
  return typeof header === 'string' ? header.trim() : undefined;
}

export async function requireApiKey(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const key = await authenticateApiKey(presentedKey(req));
    if (!key) {
      apiError(res, 401, 'UNAUTHORIZED', 'Clave de API ausente, no válida o revocada.');
      return;
    }
    // La clave fija el departamento: el resto de la petición se ejecuta en su contexto (RLS, ADR-0011)
    await runAsTenant(key.tenantId, async () => {
      const tenant = await prisma.tenant.findUnique({ where: { id: key.tenantId } });
      req.tenantId = key.tenantId;
      req.tenant = tenant;
      req.tenantName = tenant?.name;
      req.apiKey = { id: key.id, name: key.name, scopes: key.scopes };
      // En la auditoría la acción se atribuye a la clave, nunca a una persona
      req.operatorId = `API:${key.name}`.slice(0, 100);
      next();
    });
  } catch (error) {
    next(error);
  }
}

export function requireScope(scope: ApiScope) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.apiKey?.scopes.includes(scope)) {
      apiError(res, 403, 'FORBIDDEN', `La clave no tiene el permiso ${scope}.`);
      return;
    }
    next();
  };
}

/** Límite por clave (no por IP: un HIS detrás de un proxy concentra todo su tráfico en una IP). */
export const apiKeyRateLimit = rateLimit({
  store: sharedRateLimitStore('api-v1'), passOnStoreError: true,
  windowMs: 60 * 1000,
  max: () => config.apiV1RateLimitPerMinute,
  keyGenerator: (req) => `api-key:${req.apiKey?.id ?? 'anon'}`,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => { apiError(res, 429, 'RATE_LIMITED', 'Demasiadas peticiones con esta clave; espere un minuto.'); },
});
