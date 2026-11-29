import { Prisma, PrismaClient } from '@prisma/client';
import { tenantFilter } from './tenant-filter';
import { currentDbContext, tenantStore } from './tenant-context';

/**
 * Cliente único de la aplicación (PD-02, ADR-0011, opción B).
 *
 * El backend se conecta como `clinicsign_app`, que no tiene privilegios propios: cada consulta de un modelo se
 * ejecuta en una transacción corta en lote que primero fija, con `set_config(..., true)` (equivale a SET LOCAL),
 * el rol (`app_user` o `app_superadmin`) y el departamento (`app.tenant_id`) del contexto. Las políticas de RLS
 * hacen el resto. Sin contexto la consulta se rechaza aquí, y PostgreSQL tampoco la permitiría.
 *
 * Capas:
 * 1. `tenantFilter`: añade el tenantId al `where` (defensa en la aplicación, SPA-8).
 * 2. `rowLevelSecurity`: rol y departamento en la conexión (defensa en la base de datos).
 * 3. `$transaction(async tx => …)`: fija el mismo contexto en la primera sentencia de la transacción.
 *
 * DATABASE_URL la compone docker-entrypoint.sh a partir del Docker secret db_app_password.
 */

export class MissingDbContextError extends Error {
  constructor(what: string) {
    super(`Consulta sin contexto de departamento (${what}): use runAsTenant o runAsSystem`);
    this.name = 'MissingDbContextError';
  }
}

function contextOrThrow(what: string) {
  const ctx = currentDbContext();
  if (!ctx) throw new MissingDbContextError(what);
  return ctx;
}

const rowLevelSecurity = Prisma.defineExtension((client) => client.$extends({
  name: 'row-level-security',
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        // Dentro de una transacción interactiva el contexto ya está fijado en su conexión
        if (tenantStore.getStore()?.inTx) return query(args);
        const ctx = contextOrThrow(`${model}.${operation}`);
        const [, result] = await client.$transaction([
          client.$executeRaw`SELECT set_config('role', ${ctx.role}, true), set_config('app.tenant_id', ${ctx.tenantId}, true)`,
          query(args),
        ]);
        return result;
      },
    },
  },
}));

const extended = new PrismaClient().$extends(tenantFilter).$extends(rowLevelSecurity);

type Extended = typeof extended;

/** Transacción interactiva con el contexto de la operación en curso fijado en su conexión. */
function contextualTransaction(target: Extended): Extended['$transaction'] {
  return ((arg: unknown, options?: unknown) => {
    if (typeof arg !== 'function') {
      // Las transacciones en lote no pueden anidar la transacción de contexto de cada consulta
      throw new Error('prisma.$transaction([...]) no está soportado con RLS: use $transaction(async tx => ...)');
    }
    const ctx = contextOrThrow('$transaction');
    const fn = arg as (tx: unknown) => Promise<unknown>;
    return target.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('role', ${ctx.role}, true), set_config('app.tenant_id', ${ctx.tenantId}, true)`;
      return tenantStore.run({ ...tenantStore.getStore(), inTx: true }, () => fn(tx));
    }, options as Parameters<Extended['$transaction']>[1]);
  }) as Extended['$transaction'];
}

// Propiedades reasignadas sobre el cliente (p. ej. jest.spyOn en los tests) tienen prioridad
const overrides = new Map<PropertyKey, unknown>();
const prisma: Extended = new Proxy(extended, {
  get(target, prop, receiver) {
    if (overrides.has(prop)) return overrides.get(prop);
    if (prop === '$transaction') return contextualTransaction(target);
    return Reflect.get(target, prop, receiver);
  },
  set(_target, prop, value) {
    overrides.set(prop, value);
    return true;
  },
  deleteProperty(_target, prop) {
    overrides.delete(prop);
    return true;
  },
});

/** Tipo del cliente (con la extensión): el de las tareas de arranque y mantenimiento. */
export type DbClient = typeof prisma;

/** Cliente de las transacciones interactivas ($transaction(async tx => ...)) del cliente con la extensión. */
export type DbTx = Omit<typeof prisma, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>;

export default prisma;
