import type { Prisma } from '@prisma/client';
import prisma from './prisma';
import { runAsSystem, runAsTenant } from './tenant-context';
import { logger } from './logger';

/**
 * Trabajos programados y trabajadores departamento a departamento (T-02.3, ADR-0011).
 *
 * Antes el cron y los trabajadores recorrían todos los departamentos con el rol `app_superadmin` (sin RLS). Ahora
 * solo la LISTA de departamentos se lee como operación global (cruza departamentos por diseño); el trabajo de cada
 * uno se ejecuta con `runAsTenant`, rol `app_user` y RLS, de modo que un error del trabajo no puede tocar filas de otro.
 * Cada consulta del trabajo debe llevar además su `tenantId` en el `where` (defensa en la aplicación).
 */

export type JobTenant = { id: string; name: string };

/**
 * Ejecuta `fn` para cada departamento, uno tras otro, con el contexto de ese departamento. Un departamento que falla
 * se registra y no impide procesar los demás; su resultado no figura en la lista devuelta.
 */
export async function forEachTenant<T>(
  reason: string,
  fn: (tenant: JobTenant) => Promise<T>,
  where?: Prisma.TenantWhereInput,
): Promise<T[]> {
  const tenants = await runAsSystem(`${reason}: listar departamentos`, () =>
    prisma.tenant.findMany({ where, select: { id: true, name: true }, orderBy: { createdAt: 'asc' } }));
  const results: T[] = [];
  for (const tenant of tenants) {
    try {
      results.push(await runAsTenant(tenant.id, () => fn(tenant)));
    } catch (err) {
      logger.error({ err, tenantId: tenant.id, job: reason }, '[Trabajos] Falló el trabajo de un departamento; se sigue con los demás');
    }
  }
  return results;
}

/** Suma los resultados numéricos de `forEachTenant`. */
export const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);
