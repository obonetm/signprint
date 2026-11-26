import { AsyncLocalStorage } from 'async_hooks';

/**
 * Contexto de Tenant usando AsyncLocalStorage de Node.js.
 * 
 * Permite pasar el tenantId desde el middleware HTTP hasta Prisma
 * sin necesidad de pasarlo manualmente por cada función/controlador.
 * 
 * Uso:
 * - En el middleware HTTP: tenantStore.run({ tenantId }, () => next())
 * - En cualquier parte: getTenantId() → string
 */

interface TenantContext {
  tenantId: string;
}

export const tenantStore = new AsyncLocalStorage<TenantContext>();


/**
 * Intenta obtener el tenantId, devuelve null si no existe contexto.
 * Útil para código que puede ejecutarse con o sin tenant (ej: seed scripts).
 */
export function getTenantIdOrNull(): string | null {
  const store = tenantStore.getStore();
  return store?.tenantId ?? null;
}
