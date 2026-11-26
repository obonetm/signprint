import { PrismaClient } from '@prisma/client';
import { getTenantIdOrNull } from '../lib/tenant-context';

/**
 * Prisma Middleware que inyecta automáticamente el `tenantId` 
 * en todas las operaciones sobre modelos multi-tenant.
 * Actúa como red de seguridad para evitar fugas de datos (Data Leaks).
 */
export function withTenantFilter(prisma: PrismaClient) {
  prisma.$use(async (params, next) => {
    // Modelos que tienen la columna tenantId
    const multiTenantModels = [
      'Document',
      'DeviceMapping',
      'Template',
      'User',
      'AuditLog',
      'Setting',
      'BiometricKey',
      'SignatureSlot'
    ];

    if (params.model && multiTenantModels.includes(params.model)) {
      const tenantId = getTenantIdOrNull();

      if (tenantId) {
        // En consultas de lectura o borrado, inyectamos el WHERE
        if (['findMany', 'findFirst', 'findFirstOrThrow', 'findUnique', 'findUniqueOrThrow', 'count', 'aggregate', 'deleteMany', 'updateMany', 'update', 'delete'].includes(params.action)) {
          if (!params.args) params.args = {};
          if (!params.args.where) params.args.where = {};
          
          // Si el query ya tiene tenantId, lo respetamos (defensa en profundidad del controller)
          // Si no, lo inyectamos forzosamente.
          if (params.args.where.tenantId === undefined) {
            params.args.where.tenantId = tenantId;
          }
        }

        // findUnique / update / delete: desde Prisma 5 el `where` único admite filtros adicionales
        // (extendedWhereUnique), así que también se acota por tenantId. Un id de otro departamento
        // se comporta como inexistente (P2025 / null) en lugar de operar sobre datos ajenos.

        // En creación, inyectamos el tenantId en data
        if (params.action === 'create') {
          if (!params.args.data.tenantId) {
            params.args.data.tenantId = tenantId;
          }
        }

        // En createMany
        if (params.action === 'createMany') {
          if (Array.isArray(params.args.data)) {
            params.args.data = params.args.data.map((d: Record<string, unknown>) => ({ ...d, tenantId }));
          } else {
            if (!params.args.data.tenantId) {
              params.args.data.tenantId = tenantId;
            }
          }
        }
      }
    }

    return next(params);
  });

  return prisma;
}
