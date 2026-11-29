import { runAsSystem } from '../lib/tenant-context';
import fs from 'fs';
import path from 'path';
import type { DbClient } from '../lib/prisma';
import { SIGNED_FILENAME_RE } from '../utils/filename.utils';
import { logger } from '../lib/logger';

export interface RenameResult { renamed: number; recovered: number; missing: number; failed: number }

const exists = (p: string) => fs.promises.access(p).then(() => true, () => false);

/**
 * M9-a: renombra los PDF firmados antiguos (`DNI_APELLIDOS_NHC…_firmado.pdf`) a `<id del documento>_firmado.pdf`
 * en la misma carpeta y actualiza `signedPdfPath`, quitando también la ruta antigua de las descripciones de auditoría.
 *
 * Es idempotente (lo que ya tiene nombre UUID no se toca) y seguro ante fallos:
 *  - el destino es determinista, así que si el proceso muere entre el rename y la BD, la siguiente ejecución
 *    encuentra el archivo ya renombrado y solo completa la BD (`recovered`): la referencia nunca se pierde;
 *  - si la transacción de BD falla, el archivo vuelve a su nombre anterior;
 *  - si falta el archivo o el destino ya existe, no se toca nada y se avisa.
 */
async function renameSignedPdfsUnscoped(
  prisma: DbClient,
  opts: { uploadsDir?: string; dryRun?: boolean; log?: Pick<Console, 'log' | 'warn'> } = {}
): Promise<RenameResult> {
  const uploadsDir = opts.uploadsDir ?? path.join(process.cwd(), 'uploads');
  const log = opts.log ?? console;
  const result: RenameResult = { renamed: 0, recovered: 0, missing: 0, failed: 0 };

  const docs = await prisma.document.findMany({
    where: { signedPdfPath: { not: null } },
    select: { id: true, tenantId: true, signedPdfPath: true },
  });

  for (const doc of docs) {
    const oldRel = doc.signedPdfPath!;
    if (SIGNED_FILENAME_RE.test(path.basename(oldRel))) continue;

    // Nunca se cita la ruta antigua en el log: es justo el dato personal que se quiere quitar
    if (oldRel.split(/[\\/]/).includes('..') || path.isAbsolute(oldRel)) {
      result.failed++;
      log.warn(`[M9-a] Documento ${doc.id}: ruta firmada no válida, no se migra.`);
      continue;
    }

    const newRel = path.join(path.dirname(oldRel), `${doc.id}_firmado.pdf`);
    const oldFull = path.join(uploadsDir, oldRel);
    const newFull = path.join(uploadsDir, newRel);
    const [oldExists, newExists] = await Promise.all([exists(oldFull), exists(newFull)]);

    if (oldExists && newExists) {
      result.failed++;
      log.warn(`[M9-a] Documento ${doc.id}: ya existe ${newRel} junto al archivo antiguo; revísalo a mano.`);
      continue;
    }
    if (!oldExists && !newExists) {
      result.missing++;
      log.warn(`[M9-a] Documento ${doc.id}: el PDF firmado no está en disco; se deja la referencia como está.`);
      continue;
    }
    if (opts.dryRun) {
      if (oldExists) result.renamed++;
      else result.recovered++;
      continue;
    }

    const recovering = !oldExists;   // un fallo anterior dejó el archivo renombrado y la BD sin actualizar
    try {
      if (!recovering) await fs.promises.rename(oldFull, newFull);
    } catch (error) {
      result.failed++;
      log.warn(`[M9-a] Documento ${doc.id}: no se pudo renombrar el PDF (${(error as NodeJS.ErrnoException).code ?? 'error'}).`);
      continue;
    }

    try {
      await prisma.$transaction(async (tx) => {
        const { count } = await tx.document.updateMany({ where: { id: doc.id, tenantId: doc.tenantId, signedPdfPath: oldRel }, data: { signedPdfPath: newRel } });
        if (count !== 1) throw new Error('el documento cambió durante la migración');

        // Solo registros aún sin sellar en la cadena de hash (M10): reescribir uno sellado rompería la cadena.
        // En el primer arranque esta migración va antes de `sealLegacyAuditLogs`, así que limpia todos los antiguos.
        const logs = await tx.auditLog.findMany({ where: { tenantId: doc.tenantId, documentId: doc.id, chainSeq: null, description: { contains: oldRel } }, select: { id: true, description: true } });
        for (const entry of logs) {
          await tx.auditLog.update({ where: { id: entry.id }, data: { description: entry.description.split(oldRel).join(newRel) } });
        }
      });
      if (recovering) result.recovered++;
      else result.renamed++;
    } catch (error) {
      result.failed++;
      if (!recovering) await fs.promises.rename(newFull, oldFull).catch(() => {});
      log.warn(`[M9-a] Documento ${doc.id}: no se pudo actualizar la BD; el archivo conserva su nombre anterior. ${error instanceof Error ? error.message : ''}`);
    }
  }

  const total = result.renamed + result.recovered;
  if (total > 0 || result.missing > 0 || result.failed > 0) {
    log.log(`[M9-a] PDF firmados${opts.dryRun ? ' (simulación)' : ''}: ${result.renamed} renombrados, ${result.recovered} recuperados, ${result.missing} sin archivo, ${result.failed} con error.`);
  }
  return result;
}

/** Trabajo global (ADR-0011): se ejecuta con el rol app_superadmin. */
export const renameSignedPdfs: typeof renameSignedPdfsUnscoped = (...args) => runAsSystem('arranque: renombrar PDF firmados', () => renameSignedPdfsUnscoped(...args));

// Ejecución manual: `node dist/bootstrap/rename-signed-pdfs.js [--dry-run]` desde la carpeta del backend
if (require.main === module) {
  // DATABASE_URL del .env: lo carga lib/logger al importarse (en Docker ya viene en el entorno).
  // Carga diferida: importar este módulo desde server.ts no debe crear otro cliente de Prisma.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const client: DbClient = require('../lib/prisma').default;
  renameSignedPdfs(client, { dryRun: process.argv.includes('--dry-run') })
    .then(r => { process.exitCode = r.failed > 0 ? 1 : 0; })
    .catch(err => { logger.error({ err }, '[M9-a] Error en la migración de nombres'); process.exitCode = 1; })
    .finally(() => client.$disconnect());
}
