import { runAsSystem } from '../lib/tenant-context';
import type { DbClient } from '../lib/prisma';
import { GENESIS_HASH, appendAuditEntry, computeAuditHash, withAuditLock } from '../services/audit.service';

/**
 * Sellado inicial de la cadena de auditoría (M10-integridad).
 *
 * Los registros escritos antes de la migración `audit_log_hash_chain` no tienen hash. Al arrancar, para cada
 * departamento que todavía NO tiene cadena se encadenan sus registros antiguos en orden (timestamp, id) sin
 * modificar su contenido, y se añade un evento AUDIT_CHAIN_SEALED que hace de ancla «génesis»: la integridad
 * de lo anterior a ese evento solo está garantizada desde el momento del sellado, no desde su escritura.
 *
 * Si un departamento ya tiene cadena y aparecen registros sin hash, NO se sellan (sería blanquear registros
 * insertados fuera del servicio): `verifyAuditChain` los informa como UNCHAINED_RECORD. Idempotente.
 */
async function sealLegacyAuditLogsUnscoped(
  prisma: DbClient,
  log: Pick<Console, 'log' | 'warn'> = console
): Promise<{ sealedTenants: number; sealedRecords: number }> {
  const pending = await prisma.auditLog.groupBy({ by: ['tenantId'], where: { hash: null } });
  let sealedTenants = 0;
  let sealedRecords = 0;

  for (const { tenantId } of pending) {
    const sealed = await withAuditLock(tenantId, () => prisma.$transaction(async (tx) => {
      const chained = await tx.auditLog.count({ where: { tenantId, chainSeq: { not: null } } });
      if (chained > 0) {
        log.warn(`[Audit] El departamento ${tenantId} tiene registros sin sellar posteriores a su cadena: no se sellan (verifique la integridad).`);
        return 0;
      }

      const legacy = await tx.auditLog.findMany({ where: { tenantId }, orderBy: [{ timestamp: 'asc' }, { id: 'asc' }] });
      let prevHash = GENESIS_HASH;
      let chainSeq = 0;
      for (const row of legacy) {
        chainSeq++;
        const hash = computeAuditHash({ ...row, chainSeq, prevHash });
        await tx.auditLog.update({ where: { id: row.id }, data: { chainSeq, prevHash, hash } });
        prevHash = hash;
      }

      // Ancla génesis: a partir de aquí el servicio de auditoría continúa la cadena con normalidad
      await appendAuditEntry(tx, {
        tenantId,
        eventType: 'AUDIT_CHAIN_SEALED',
        operatorId: 'SYSTEM',
        description: `Sellado inicial de la cadena de auditoría: ${legacy.length} registros anteriores a M10-integridad encadenados en el arranque.`,
      });
      return legacy.length;
    }, { timeout: 60_000 }));

    if (sealed > 0) {
      sealedTenants++;
      sealedRecords += sealed;
    }
  }

  if (sealedRecords > 0) log.log(`[Audit] Cadena de auditoría sellada: ${sealedRecords} registros antiguos en ${sealedTenants} departamento(s).`);
  return { sealedTenants, sealedRecords };
}

/** Trabajo global (ADR-0011): se ejecuta con el rol app_superadmin. */
export const sealLegacyAuditLogs: typeof sealLegacyAuditLogsUnscoped = (...args) => runAsSystem('arranque: sellar cadena de auditoría antigua', () => sealLegacyAuditLogsUnscoped(...args));
