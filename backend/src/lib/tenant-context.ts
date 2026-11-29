import { AsyncLocalStorage } from 'async_hooks';
import { logger } from './logger';

/**
 * Contexto de base de datos de la operación en curso (AsyncLocalStorage), que lleva el departamento hasta Prisma
 * sin pasarlo por cada función. Con PostgreSQL y RLS (PD-02, ADR-0011) decide además con qué rol se ejecuta cada
 * consulta:
 * - `tenantId`: rol `app_user` y `app.tenant_id` = ese departamento (las políticas solo dejan ver sus filas).
 * - `system`: rol `app_superadmin` (todas las filas), para SuperAdmin, búsquedas previas a autenticar y trabajos
 *   globales. Siempre con un motivo legible, que va al log.
 * Sin contexto, la consulta se rechaza (ver lib/prisma.ts) y PostgreSQL tampoco la permitiría.
 *
 * Quién lo fija: el middleware resolve-tenant (HTTP), `runAsTenant` (cron, trabajadores, API v1, Socket.io) y
 * `runAsSystem` (código global).
 */
export interface TenantContext {
  tenantId?: string;
  /** Motivo de una operación global (rol app_superadmin). */
  system?: string;
  /** Dentro de una transacción interactiva que ya fijó el contexto en su conexión. */
  inTx?: boolean;
}

export const tenantStore = new AsyncLocalStorage<TenantContext>();

/** Devuelve el tenantId del contexto, o null (sin contexto o en una operación global). */
export function getTenantIdOrNull(): string | null {
  const store = tenantStore.getStore();
  return store?.system ? null : (store?.tenantId ?? null);
}

/**
 * Ejecuta `fn` dentro de `ctx`. Las consultas de Prisma son perezosas (solo se ejecutan al llamar a `then()`): si
 * `fn` devuelve una promesa, se arranca aquí dentro, o el `await` de quien llama la ejecutaría ya sin contexto.
 */
function runIn<T>(ctx: TenantContext, fn: () => T): T {
  return tenantStore.run(ctx, () => {
    const result = fn();
    if (result && typeof (result as { then?: unknown }).then === 'function') {
      return (result as unknown as PromiseLike<unknown>).then(value => value) as unknown as T;
    }
    return result;
  });
}

/** Ejecuta `fn` con el contexto de un departamento (rol app_user). */
export function runAsTenant<T>(tenantId: string, fn: () => T): T {
  // Reentrante: ya en el contexto de ese departamento (p. ej. dentro de su transacción interactiva) no se toca
  const store = tenantStore.getStore();
  if (store && !store.system && store.tenantId === tenantId) return fn();
  return runIn({ tenantId }, fn);
}

/**
 * Ejecuta `fn` como operación global (rol app_superadmin, todas las filas). Solo para lo que cruza departamentos
 * por diseño; el motivo queda en el log de depuración.
 */
export function runAsSystem<T>(reason: string, fn: () => T): T {
  logger.debug({ reason }, '[BD] Operación global (app_superadmin)');
  return runIn({ system: reason }, fn);
}

/** Rol y departamento con que debe ejecutarse una consulta, o null si no hay contexto. */
export function currentDbContext(): { role: 'app_user' | 'app_superadmin'; tenantId: string } | null {
  const store = tenantStore.getStore();
  if (store?.system) return { role: 'app_superadmin', tenantId: '' };
  if (store?.tenantId) return { role: 'app_user', tenantId: store.tenantId };
  return null;
}
