import { forEachTenant, sum } from '../lib/tenant-jobs';
import { Prisma } from '@prisma/client';
import cron from 'node-cron';
import fs from 'fs';
import path from 'path';
import prisma from '../lib/prisma';
import { appendAuditEntry, withAuditTransaction } from './audit.service';
import { DocumentEvent, SYSTEM_CRON_ACTOR, transition } from '../domain/documentState';
import {
  lockTimeoutMs, DOCUMENT_STATUS, PURGED_FILENAME, MIN_EXPIRATION_HOURS, MAX_EXPIRATION_HOURS, PENDING_EXPIRATION_HOURS, retentionYears,
} from '../constants';
// SPA-7: estas constantes viven en constants.ts; se reexportan para quien las importe de aquí (los tests)
export { MIN_EXPIRATION_HOURS, MAX_EXPIRATION_HOURS, PENDING_EXPIRATION_HOURS, retentionYears };
import { SocketService } from './socket.service';
import { checkCertificateExpiry } from './certificate-expiry.service';
import { checkServerCertificates } from './server-certificates.service';
import { logger } from '../lib/logger';
import { runExclusive } from '../lib/redis';
import { addLateTimestamps, DOCUMENT_TIMESTAMPS_LOCK, parsePathList, renewDueArchiveTimestamps } from './archive-renewal.service';
import { anchorAllTenants, stampPendingAnchors } from './audit-anchor.service';

/** B6: horas de caducidad de un documento según su plantilla. */
export const expirationHoursOf = (template?: { expirationHours: number | null } | null): number =>
  template?.expirationHours ?? PENDING_EXPIRATION_HOURS;

/**
 * Caduca los documentos PENDING antiguos (marca MARKING_FOR_DELETION → borra el PDF → EXPIRED).
 * Procesa también los MARKING_FOR_DELETION huérfanos que dejó una ejecución anterior interrumpida:
 * antes solo se miraban si en esta pasada se marcaba alguno nuevo, y se quedaban atascados para siempre.
 * Devuelve cuántos documentos han pasado a EXPIRED.
 */
async function expirePendingDocumentsForTenant(tenantId: string, now: Date): Promise<number> {
  const hourMs = 60 * 60 * 1000;

  // 1. B6: cada documento caduca a las horas de su plantilla (12 por defecto). Candidatos: los que superan el mínimo
  const candidates = await prisma.document.findMany({
    where: { tenantId, status: DOCUMENT_STATUS.PENDING, createdAt: { lt: new Date(now.getTime() - MIN_EXPIRATION_HOURS * hourMs) } },
    select: { id: true, tenantId: true, status: true, createdAt: true, template: { select: { expirationHours: true } } },
  });
  const due = candidates.filter(d => d.createdAt.getTime() < now.getTime() - expirationHoursOf(d.template) * hourMs);

  // Bloqueo distribuido (OCC): marcar atómicamente cada documento a borrar (solo si sigue PENDING).
  // T-00.6: transición MARK_EXPIRED, una por documento y auditada (DOCUMENT_EXPIRING); antes era un updateMany
  // masivo sin auditoría. Si un documento falla, el resto se marca igual y él se reintenta en la próxima pasada
  for (const doc of due) {
    try {
      await withAuditTransaction(doc.tenantId, tx => transition(tx, doc, DocumentEvent.MARK_EXPIRED, SYSTEM_CRON_ACTOR, {
        description: `Plazo de firma de ${expirationHoursOf(doc.template)} horas vencido: el documento se marca para caducar y se borrará su archivo.`,
      }));
    } catch (error) {
      logger.error({ err: error }, `[Cron] No se pudo marcar para caducar el documento ${doc.id}`);
    }
  }

  // 2. Todos los marcados, recién o en una pasada anterior que no terminó
  const expiredDocs = await prisma.document.findMany({
    where: { tenantId, status: DOCUMENT_STATUS.MARKING_FOR_DELETION },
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

      // T-00.6: transición EXPIRE (MARKING_FOR_DELETION → EXPIRED) con DOCUMENT_EXPIRED; null si otra instancia ya lo cerró
      const done = await withAuditTransaction(doc.tenantId, async (tx) => (await transition(tx, doc, DocumentEvent.EXPIRE, SYSTEM_CRON_ACTOR, {
        data: { pdfFilePath: null }, // el archivo ya no existe físicamente
        description: `El documento caducó tras ${expirationHoursOf(doc.template)} horas sin ser firmado. Archivo físico eliminado automáticamente.`,
      })) !== null);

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
 * Libera los bloqueos de firma abandonados: un documento en PROCESSING con `lockedAt` más antiguo que
 * el umbral (LOCK_TIMEOUT_MINUTES) vuelve a PENDING. Un PROCESSING sin `lockedAt` (no debería existir: el reclamo
 * siempre lo fija) también se considera abandonado, para que nunca quede bloqueado para siempre. Devuelve cuántos se
 * han liberado.
 */
async function releaseStaleLocksForTenant(tenantId: string, now: Date, timeoutMs: number): Promise<number> {
  const threshold = new Date(now.getTime() - timeoutMs);
  const stale = await prisma.document.findMany({
    where: { tenantId, status: DOCUMENT_STATUS.PROCESSING, OR: [{ lockedAt: null }, { lockedAt: { lt: threshold } }] }
  });

  let released = 0;
  for (const doc of stale) {
    try {
      // T-00.6: transición RELEASE_STALE_LOCK (PROCESSING → PENDING) con DOCUMENT_UNLOCKED.
      // OCC: si se firmó o liberó mientras tanto, la versión ya no coincide y no se toca (devuelve null)
      const done = await withAuditTransaction(doc.tenantId, async (tx) => (await transition(tx, doc, DocumentEvent.RELEASE_STALE_LOCK, SYSTEM_CRON_ACTOR, {
        where: { version: doc.version },
        data: {
          lockedByTabletId: null,
          lockedByOperatorId: null,
          lockedAt: null,
          signNonceHash: null,
          version: { increment: 1 }
        },
        description: `Bloqueo abandonado liberado automáticamente (tableta ${doc.lockedByTabletId ?? 'desconocida'}, operador ${doc.lockedByOperatorId ?? 'desconocido'}, bloqueado desde ${doc.lockedAt?.toISOString() ?? 'fecha desconocida'}).`,
      })) !== null);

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
      await runExclusive('cron:expire-pending', 30 * 60000, expirePendingDocuments);
    } catch (error: unknown) {
      logger.error({ err: error }, '[Cron] [CRÍTICO] Fallo en la limpieza de documentos antiguos (Riesgo de llenado de disco local / DoS pasivo)');
    }
  });

  // Cada 5 minutos: liberar bloqueos PROCESSING abandonados
  cron.schedule('*/5 * * * *', async () => {
    try {
      await runExclusive('cron:release-stale-locks', 4 * 60000, releaseStaleLocks);
    } catch (error: unknown) {
      logger.error({ err: error }, '[Cron] Fallo al liberar bloqueos de firma abandonados');
    }
  });

  // Cada minuto: T-03.2b (ADR-0010) reintentar los sellados pendientes (TSA caída) que toquen según su retroceso
  let sealing = false;
  cron.schedule('* * * * *', async () => {
    if (sealing) return; // un ciclo lento no se solapa con el siguiente
    sealing = true;
    try {
      const { SignatureService } = await import('./signature.service');
      const counts = await runExclusive('cron:retry-pending-seals', 10 * 60000, () => SignatureService.retryPendingSeals());
      if (counts && (counts.sealed || counts.failed)) logger.info(counts, '[Cron] Sellados pendientes reintentados');
    } catch (error: unknown) {
      logger.error({ err: error }, '[Cron] Fallo al reintentar los sellados pendientes');
    } finally {
      sealing = false;
    }
  });

  // Cada día a las 7:00: aviso en el log si el certificado de sello del hospital caduca en < 30 días (L7, ADR-0019), y
  // de los certificados del servidor (TLS) a 30 y 7 días (T-06.5); el panel de IT lo muestra también
  cron.schedule('0 7 * * *', async () => {
    try {
      await runExclusive('cron:certificate-expiry', 10 * 60000, async () => {
        await checkCertificateExpiry();
        checkServerCertificates();
      });
    } catch (error: unknown) {
      logger.error({ err: error }, '[Cron] Fallo al revisar la caducidad de los certificados');
    }
  });

  // 2. Purga RGPD (M9-b) - a las 3 AM diariamente
  cron.schedule('0 3 * * *', async () => {
    try {
      const result = await runExclusive('cron:gdpr-purge', 120 * 60000, purgeExpiredDocuments);
      const { purged, failed } = result ?? { purged: 0, failed: 0 };
      if (purged > 0 || failed > 0) logger.info(`[Cron] Purga RGPD: ${purged} documentos purgados, ${failed} con error.`);
    } catch (error) {
      logger.error({ err: error }, '[Cron] [CRÍTICO] Fallo en la purga RGPD');
    }
  });

  // E5: renovar los sellos de tiempo de archivo (PAdES B-LTA) que caducan pronto - a las 4:30 diariamente
  cron.schedule('30 4 * * *', async () => {
    try {
      await runExclusive(DOCUMENT_TIMESTAMPS_LOCK, 120 * 60000, () => renewDueArchiveTimestamps());
    } catch (error) {
      logger.error({ err: error }, '[Cron] Fallo al renovar los sellos de tiempo de archivo');
    }
  });

  // ADR-0020 (PD-08): cada hora (a y 45), ancla de la auditoría de cada departamento con eventos nuevos y sello de
  // tiempo de las anclas pendientes (sin TSA configurada quedan sin sello y se reintentan en la siguiente pasada)
  cron.schedule('45 * * * *', async () => {
    try {
      const result = await runExclusive('cron:audit-anchors', 30 * 60000, async () => ({ ...(await anchorAllTenants()), ...(await stampPendingAnchors()) }));
      if (result && (result.anchored || result.failed || result.pending)) logger.info(result, '[Cron] Anclas de la auditoría');
    } catch (error) {
      logger.error({ err: error }, '[Cron] Fallo en las anclas de la auditoría');
    }
  });
  // ADR-0017: cada hora (a y 20), sello de tiempo posterior de los documentos sellados sin TSA. Sin TSA configurada, el
  // motor responde 409 y la pasada termina sin hacer nada. Al guardar la TSA en la pantalla se lanza también enseguida
  cron.schedule('20 * * * *', async () => {
    try {
      const result = await runExclusive(DOCUMENT_TIMESTAMPS_LOCK, 120 * 60000, () => addLateTimestamps());
      if (result && (result.stamped || result.failed)) logger.info(result, '[Cron] Sello de tiempo posterior');
    } catch (error) {
      logger.error({ err: error }, '[Cron] Fallo en el sello de tiempo posterior');
    }
  });
};



/**
 * Purga RGPD (M9-b): borra del disco el PDF original y el firmado de los documentos cuyo plazo de
 * conservación ha vencido y anonimiza sus datos personales en la BD. El registro y su auditoría se
 * conservan (sin datos personales) para no romper la cadena de hash. Idempotente: lo ya purgado no se toca.
 */
async function purgeExpiredDocumentsForTenant(tenantId: string, now: Date): Promise<{ purged: number; failed: number }> {
  const cutoff = new Date(now);
  cutoff.setFullYear(cutoff.getFullYear() - retentionYears());

  const expired = await prisma.document.findMany({
    where: {
      tenantId,
      filename: { not: PURGED_FILENAME },
      OR: [
        { signedAt: { lt: cutoff } },
        { signedAt: null, createdAt: { lt: cutoff } },
      ],
    },
    select: { id: true, tenantId: true, pdfFilePath: true, signedPdfPath: true, previousPdfPaths: true },
  });

  let purged = 0;
  let failed = 0;
  for (const doc of expired) {
    try {
      // Primero los ficheros: si fallara el borrado, la BD sigue indicando dónde están y se reintenta mañana
      // T-03.3: también las versiones anteriores del PDF firmado (ampliaciones B-LTA)
      for (const rel of [doc.pdfFilePath, doc.signedPdfPath, ...parsePathList(doc.previousPdfPaths)]) {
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
            previousPdfPaths: Prisma.DbNull,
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

// Trabajos programados (ADR-0011): departamento a departamento, cada uno con su contexto (rol app_user y RLS)
/** Caduca los documentos PENDING de cada departamento. Devuelve cuántos han pasado a EXPIRED. */
export const expirePendingDocuments = async (now: Date = new Date()): Promise<number> =>
  sum(await forEachTenant('cron: caducar documentos pendientes', t => expirePendingDocumentsForTenant(t.id, now)));

/** Libera los bloqueos de firma abandonados de cada departamento. Devuelve cuántos. */
export const releaseStaleLocks = async (now: Date = new Date(), timeoutMs: number = lockTimeoutMs()): Promise<number> =>
  sum(await forEachTenant('cron: liberar bloqueos caducados', t => releaseStaleLocksForTenant(t.id, now, timeoutMs)));

/** Purga RGPD de cada departamento. */
export const purgeExpiredDocuments = async (now: Date = new Date()): Promise<{ purged: number; failed: number }> => {
  const results = await forEachTenant('cron: purga por retención', t => purgeExpiredDocumentsForTenant(t.id, now));
  return { purged: sum(results.map(r => r.purged)), failed: sum(results.map(r => r.failed)) };
};