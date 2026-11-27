import cron from 'node-cron';
import fs from 'fs';
import path from 'path';
import prisma from '../lib/prisma';
import { appendAuditEntry, withAuditTransaction } from './audit.service';
import { lockTimeoutMs, DOCUMENT_STATUS, PURGED_FILENAME } from '../constants';
import { SocketService } from './socket.service';
import { checkCertificateExpiry } from './certificate-expiry.service';
import { logger } from '../lib/logger';
import { renewDueArchiveTimestamps } from './archive-renewal.service';

/** Horas que un documento puede esperar en PENDING antes de caducar, si su plantilla no fija otras (B6). */
export const PENDING_EXPIRATION_HOURS = 12;
/** B6: límites de la caducidad por plantilla (en horas). */
export const MIN_EXPIRATION_HOURS = 1;
export const MAX_EXPIRATION_HOURS = 720;

/** B6: horas de caducidad de un documento según su plantilla. */
export const expirationHoursOf = (template?: { expirationHours: number | null } | null): number =>
  template?.expirationHours ?? PENDING_EXPIRATION_HOURS;

/**
 * Caduca los documentos PENDING antiguos (marca MARKING_FOR_DELETION → borra el PDF → EXPIRED).
 * Procesa también los MARKING_FOR_DELETION huérfanos que dejó una ejecución anterior interrumpida (L5):
 * antes solo se miraban si en esta pasada se marcaba alguno nuevo, y se quedaban atascados para siempre.
 * Devuelve cuántos documentos han pasado a EXPIRED.
 */
export async function expirePendingDocuments(now: Date = new Date()): Promise<number> {
  const hourMs = 60 * 60 * 1000;

  // 1. B6: cada documento caduca a las horas de su plantilla (12 por defecto). Candidatos: los que superan el mínimo
  const candidates = await prisma.document.findMany({
    where: { status: DOCUMENT_STATUS.PENDING, createdAt: { lt: new Date(now.getTime() - MIN_EXPIRATION_HOURS * hourMs) } },
    select: { id: true, createdAt: true, template: { select: { expirationHours: true } } },
  });
  const due = candidates
    .filter(d => d.createdAt.getTime() < now.getTime() - expirationHoursOf(d.template) * hourMs)
    .map(d => d.id);

  // Bloqueo distribuido (OCC): marcar atómicamente los documentos a borrar (solo si siguen PENDING)
  if (due.length > 0) {
    await prisma.document.updateMany({
      where: { id: { in: due }, status: DOCUMENT_STATUS.PENDING },
      data: { status: DOCUMENT_STATUS.MARKING_FOR_DELETION }
    });
  }

  // 2. Todos los marcados, recién o en una pasada anterior que no terminó
  const expiredDocs = await prisma.document.findMany({
    where: { status: DOCUMENT_STATUS.MARKING_FOR_DELETION },
    include: { template: { select: { expirationHours: true } } },
  });

  let expired = 0;
  for (const doc of expiredDocs) {
    try {
      if (doc.pdfFilePath && !doc.pdfFilePath.includes('..')) {
        const filePath = path.join(process.cwd(), 'uploads', doc.pdfFilePath);
        // Solo se ignora que el archivo ya no exista: con cualquier otro error (permisos, disco) el documento
        // se queda en MARKING_FOR_DELETION y se reintenta en la próxima pasada, sin auditar un borrado que no ocurrió
        await fs.promises.unlink(filePath).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e; });
      }

      const done = await withAuditTransaction(doc.tenantId, async (tx) => {
        const { count } = await tx.document.updateMany({
          where: { id: doc.id, status: DOCUMENT_STATUS.MARKING_FOR_DELETION },
          data: { status: DOCUMENT_STATUS.EXPIRED, pdfFilePath: null } // el archivo ya no existe físicamente
        });
        if (count === 0) return false; // otra instancia ya lo cerró

        await appendAuditEntry(tx, {
          tenantId: doc.tenantId,
          documentId: doc.id,
          eventType: 'DOCUMENT_EXPIRED',
          operatorId: 'SYSTEM_CRON',
          description: `El documento caducó tras ${expirationHoursOf(doc.template)} horas sin ser firmado. Archivo físico eliminado automáticamente.`
        });
        return true;
      });

      if (done) {
        expired++;
        // eslint-disable-next-line @typescript-eslint/no-unused-vars -- la plantilla solo hacía falta para el texto
        const { template, ...plain } = doc;
        SocketService.emitDocument(doc.tenantId, 'document:updated', { ...plain, status: DOCUMENT_STATUS.EXPIRED });
      }
    } catch (error) {
      // Un documento que falla no impide procesar el resto; se reintenta en la próxima pasada
      logger.error({ err: error }, `[Cron] No se pudo caducar el documento ${doc.id}`);
    }
  }

  if (expired > 0) {
    logger.info(`[Cron] Limpieza completada. ${expired} documentos expirados.`);
  }
  return expired;
}

/**
 * Libera los bloqueos de firma abandonados (L5): un documento en PROCESSING con `lockedAt` más antiguo que
 * el umbral (LOCK_TIMEOUT_MINUTES) vuelve a PENDING. Los PROCESSING sin `lockedAt` (anteriores a la
 * migración) también se consideran abandonados. Devuelve cuántos se han liberado.
 */
export async function releaseStaleLocks(now: Date = new Date(), timeoutMs: number = lockTimeoutMs()): Promise<number> {
  const threshold = new Date(now.getTime() - timeoutMs);
  const stale = await prisma.document.findMany({
    where: { status: DOCUMENT_STATUS.PROCESSING, OR: [{ lockedAt: null }, { lockedAt: { lt: threshold } }] }
  });

  let released = 0;
  for (const doc of stale) {
    try {
      const done = await withAuditTransaction(doc.tenantId, async (tx) => {
        // OCC: si se firmó o liberó mientras tanto, la versión ya no coincide y no se toca
        const { count } = await tx.document.updateMany({
          where: { id: doc.id, status: DOCUMENT_STATUS.PROCESSING, version: doc.version },
          data: {
            status: DOCUMENT_STATUS.PENDING,
            lockedByTabletId: null,
            lockedByOperatorId: null,
            lockedAt: null,
            signNonceHash: null,
            version: { increment: 1 }
          }
        });
        if (count === 0) return false;

        await appendAuditEntry(tx, {
          tenantId: doc.tenantId,
          documentId: doc.id,
          eventType: 'DOCUMENT_UNLOCKED',
          operatorId: 'SYSTEM_CRON',
          description: `Bloqueo abandonado liberado automáticamente (tableta ${doc.lockedByTabletId ?? 'desconocida'}, operador ${doc.lockedByOperatorId ?? 'desconocido'}, bloqueado desde ${doc.lockedAt?.toISOString() ?? 'fecha desconocida'}).`
        });
        return true;
      });

      if (done) {
        released++;
        SocketService.emitDocument(doc.tenantId, 'document:updated', { ...doc, status: DOCUMENT_STATUS.PENDING });
      }
    } catch (error) {
      logger.error({ err: error }, `[Cron] No se pudo liberar el bloqueo del documento ${doc.id}`);
    }
  }

  if (released > 0) {
    logger.warn(`[Cron] ${released} bloqueo(s) de firma abandonado(s) liberado(s) (más de ${Math.round(timeoutMs / 60000)} min en PROCESSING).`);
  }
  return released;
}

export const startCronJobs = () => {
  // Cada hora: caducar documentos PENDING antiguos y recoger los huérfanos en MARKING_FOR_DELETION
  cron.schedule('0 * * * *', async () => {
    logger.info('[Cron] Iniciando limpieza de PDFs PENDING antiguos...');
    try {
      await expirePendingDocuments();
    } catch (error: unknown) {
      logger.error({ err: error }, '[Cron] [CRÍTICO] Fallo en la limpieza de documentos antiguos (Riesgo de llenado de disco local / DoS pasivo)');
    }
  });

  // Cada 5 minutos: liberar bloqueos PROCESSING abandonados
  cron.schedule('*/5 * * * *', async () => {
    try {
      await releaseStaleLocks();
    } catch (error: unknown) {
      logger.error({ err: error }, '[Cron] Fallo al liberar bloqueos de firma abandonados');
    }
  });

  // Cada día a las 7:00: aviso en el log si el certificado de sellado de algún departamento caduca en < 30 días (L7)
  cron.schedule('0 7 * * *', async () => {
    try {
      await checkCertificateExpiry();
    } catch (error: unknown) {
      logger.error({ err: error }, '[Cron] Fallo al revisar la caducidad de los certificados');
    }
  });

  // 2. Purga RGPD (M9-b) - a las 3 AM diariamente
  cron.schedule('0 3 * * *', async () => {
    try {
      const { purged, failed } = await purgeExpiredDocuments();
      if (purged > 0 || failed > 0) logger.info(`[Cron] Purga RGPD: ${purged} documentos purgados, ${failed} con error.`);
    } catch (error) {
      logger.error({ err: error }, '[Cron] [CRÍTICO] Fallo en la purga RGPD');
    }
  });

  // E5: renovar los sellos de tiempo de archivo (PAdES B-LTA) que caducan pronto - a las 4:30 diariamente
  cron.schedule('30 4 * * *', async () => {
    try {
      await renewDueArchiveTimestamps();
    } catch (error) {
      logger.error({ err: error }, '[Cron] Fallo al renovar los sellos de tiempo de archivo');
    }
  });
};

/**
 * Plazo de conservación: 5 años desde la firma (los no firmados, desde su creación). Decisión del
 * 2026-11-26, alineada con el mínimo de la Ley 41/2002 (art. 17.1); antes eran 4. Configurable con
 * RETENTION_YEARS (p. ej. si la normativa autonómica exige más).
 */
export const retentionYears = (): number => {
  const v = Number(process.env.RETENTION_YEARS);
  return Number.isInteger(v) && v >= 1 ? v : 5;
};


/**
 * Purga RGPD (M9-b): borra del disco el PDF original y el firmado de los documentos cuyo plazo de
 * conservación ha vencido y anonimiza sus datos personales en la BD. El registro y su auditoría se
 * conservan (sin datos personales) para no romper la cadena de hash. Idempotente: lo ya purgado no se toca.
 */
export async function purgeExpiredDocuments(now: Date = new Date()): Promise<{ purged: number; failed: number }> {
  const cutoff = new Date(now);
  cutoff.setFullYear(cutoff.getFullYear() - retentionYears());

  const expired = await prisma.document.findMany({
    where: {
      filename: { not: PURGED_FILENAME },
      OR: [
        { signedAt: { lt: cutoff } },
        { signedAt: null, createdAt: { lt: cutoff } },
      ],
    },
    select: { id: true, tenantId: true, pdfFilePath: true, signedPdfPath: true },
  });

  let purged = 0;
  let failed = 0;
  for (const doc of expired) {
    try {
      // Primero los ficheros: si fallara el borrado, la BD sigue indicando dónde están y se reintenta mañana
      for (const rel of [doc.pdfFilePath, doc.signedPdfPath]) {
        if (rel) await fs.promises.unlink(path.join(process.cwd(), 'uploads', rel)).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e; });
      }
      await withAuditTransaction(doc.tenantId, async (tx) => {
        await tx.document.update({
          where: { id: doc.id },
          data: {
            extractedMetadata: '[GDPR_PURGED]',
            encryptedVector: '[GDPR_PURGED]',
            evidenceJson: '[GDPR_PURGED]', // puede contener la justificación escrita por el profesional (A3)
            originPc: '[PURGED]',
            filename: PURGED_FILENAME,
            pdfFilePath: null,
            signedPdfPath: null,
          },
        });
        // B1: identificación de los firmantes
        await tx.signatureSlot.updateMany({
          where: { documentId: doc.id },
          data: { signerName: '[PURGED]', signerIdNumber: null, relation: null },
        });
        await appendAuditEntry(tx, {
          tenantId: doc.tenantId,
          documentId: doc.id,
          eventType: 'DOCUMENT_PURGED',
          operatorId: 'SYSTEM_CRON',
          description: `Plazo de conservación de ${retentionYears()} años vencido: PDF eliminados y datos personales anonimizados.`,
        });
      });
      purged++;
    } catch (error) {
      failed++;
      logger.error({ err: error }, `[Cron] Purga RGPD: no se pudo purgar el documento ${doc.id}`);
    }
  }
  return { purged, failed };
}
