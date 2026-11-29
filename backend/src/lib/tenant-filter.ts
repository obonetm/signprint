import { Prisma } from '@prisma/client';
import { getTenantIdOrNull } from './tenant-context';

/**
 * Red de seguridad por departamento (AUDITORIA SPA-8). Con un departamento en el contexto de la petición, toda
 * consulta sobre un modelo con `tenantId` queda acotada a él, aunque el código olvide ponerlo: un id de otro
 * departamento se comporta como inexistente (null / P2025) en lugar de operar sobre datos ajenos.
 *
 * Antes era un `prisma.$use` (obsoleto en Prisma 5 y eliminado en Prisma 6) que no cubría Device, ApiKey, Webhook ni
 * WebhookDelivery, ni las acciones upsert y groupBy. El código sigue pasando el tenantId explícito: esto es la defensa
 * en profundidad, y si la consulta ya lo trae se respeta.
 */
export const TENANT_MODELS = [
  'Device', 'ApiKey', 'Webhook', 'WebhookDelivery', 'Document', 'AuditLog', 'Template', 'User', 'Setting',
  'DeviceMapping', 'SignatureSlot', 'BiometricKey', 'PendingSeal', 'Agent', 'AgentEnrollmentCode',
] as const;

const WHERE_ACTIONS = new Set([
  'findMany', 'findFirst', 'findFirstOrThrow', 'findUnique', 'findUniqueOrThrow', 'count', 'aggregate', 'groupBy',
  'update', 'updateMany', 'updateManyAndReturn', 'delete', 'deleteMany', 'upsert',
]);

type Args = Record<string, unknown> & { where?: Record<string, unknown>; data?: unknown; create?: Record<string, unknown> };

/** `where: { tenantId_key: { tenantId, key } }`: la clave compuesta ya fija el departamento. */
const hasCompoundTenant = (where: Record<string, unknown>): boolean =>
  Object.entries(where).some(([k, v]) => k.includes('tenantId') && typeof v === 'object' && v !== null && 'tenantId' in v);

/** Añade el departamento a los argumentos de una consulta (función pura: la prueban los tests). */
export function scopeArgs(model: string, operation: string, args: unknown, tenantId: string | null): unknown {
  if (!tenantId || !(TENANT_MODELS as readonly string[]).includes(model)) return args;
  const a: Args = { ...((args ?? {}) as Args) };

  if (WHERE_ACTIONS.has(operation)) {
    const where = { ...(a.where ?? {}) };
    // Si la consulta ya trae tenantId (defensa en profundidad del controlador), se respeta; también dentro de una
    // clave única compuesta (p. ej. Setting.tenantId_key: el perfil global vive en el departamento por defecto)
    if (where.tenantId === undefined && !hasCompoundTenant(where)) where.tenantId = tenantId;
    a.where = where;
  }
  const withTenant = (d: unknown) => {
    const row = (d ?? {}) as Record<string, unknown>;
    return row.tenantId ? row : { ...row, tenantId };
  };
  if (operation === 'create') a.data = withTenant(a.data);
  if (operation === 'upsert') a.create = withTenant(a.create) as Record<string, unknown>;
  if (operation === 'createMany' || operation === 'createManyAndReturn') {
    a.data = Array.isArray(a.data) ? a.data.map(d => ({ ...(d as object), tenantId })) : withTenant(a.data);
  }
  return a;
}

export const tenantFilter = Prisma.defineExtension({
  name: 'tenant-filter',
  query: {
    $allModels: {
      $allOperations({ model, operation, args, query }) {
        return query(scopeArgs(model, operation, args, getTenantIdOrNull()) as typeof args);
      },
    },
  },
});
