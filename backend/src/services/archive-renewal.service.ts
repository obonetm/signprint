import { runAsSystem } from '../lib/tenant-context';
import { decodeJson, reuseJson } from '../lib/json-column';
import { forEachTenant } from '../lib/tenant-jobs';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import prisma from '../lib/prisma';
import { logger } from '../lib/logger';
import { DOCUMENT_STATUS, PURGED_FILENAME } from '../constants';
import { appendAuditEntry, withAuditTransaction } from './audit.service';
import { parsePadesHeaders } from './tsa.service';
import { parseHashList } from './verification.service';
import { ENGINE_KEY_REJECTED_MESSAGE, ENGINE_TIMEOUTS, engineFetch } from '../lib/engine-client';
import { config } from '../config-schema';

/**
 * E5 · Renovación del sello de tiempo de archivo (PAdES B-LTA).
 *
 * Un PDF B-LTA sigue siendo verificable mientras su último sello de tiempo de documento sea válido. Antes de
 * que caduque el certificado de la TSA (PADES_RENEW_BEFORE_DAYS, 180 días por defecto) se le añade, en una
 * revisión incremental, la información de validación actual y un sello nuevo. El contenido firmado no cambia,
 * pero sí los bytes del archivo: la huella anterior se guarda en previousPdfSha256s y /verificar acepta
 * también las copias anteriores.
 */

const UPLOADS_DIR = path.join(process.cwd(), 'uploads');
const renewBeforeDays = () => config.padesRenewBeforeDays;
const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

/**
 * - failed: problema de ESTE documento (archivo ausente, huella distinta, respuesta no válida): se sigue con el resto.
 * - engine-unavailable: el motor no responde o falla (5xx): afecta a todos, la tanda se corta tras varios seguidos.
 */
type RenewOutcome = 'renewed' | 'failed' | 'engine-unavailable' | 'tsa-disabled';

/** Fallos seguidos del motor tras los que se corta la tanda (cada llamada puede tardar hasta 60 s). */
const MAX_CONSECUTIVE_ENGINE_FAILURES = 3;

async function callEngine(pdf: Buffer): Promise<Response> {
  const form = new FormData();
  form.append('file', new Blob([pdf], { type: 'application/pdf' }), 'document.pdf');
  return engineFetch('/api/pdf/renew-archive-timestamp', { body: form, timeoutMs: ENGINE_TIMEOUTS.renewal });
}

/** Rutas de las versiones anteriores (jsonb en BD); una lista dañada se trata como vacía. */
export function parsePathList(raw: unknown): string[] {
  const list = decodeJson(raw);
  return Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string' && !p.includes('..')) : [];
}

async function renewArchiveTimestampUnscoped(documentId: string): Promise<RenewOutcome> {
  const doc = await prisma.document.findUnique({
    where: { id: documentId },
    select: { id: true, tenantId: true, signedPdfPath: true, signedPdfSha256: true, previousPdfSha256s: true, previousPdfPaths: true, filename: true, status: true },
  });
  if (!doc?.signedPdfPath || doc.status !== DOCUMENT_STATUS.COMPLETED || doc.filename === PURGED_FILENAME || doc.signedPdfPath.includes('..')) return 'failed';
  const file = path.join(UPLOADS_DIR, doc.signedPdfPath);
  let current: Buffer;
  try {
    current = await fs.promises.readFile(file);
  } catch (err) {
    logger.error({ err, documentId }, '[E5] No se puede leer el PDF firmado: no se renueva su sello de archivo');
    return 'failed';
  }
  if (doc.signedPdfSha256 && sha256(current) !== doc.signedPdfSha256) {
    logger.error({ documentId }, '[E5] El PDF firmado no coincide con su huella registrada: no se renueva');
    return 'failed';
  }

  let res: Response;
  try {
    res = await callEngine(current);
  } catch (err) {
    logger.warn({ err, documentId }, '[E5] El motor no responde para renovar el sello de archivo');
    return 'engine-unavailable';
  }
  if (res.status === 409) return 'tsa-disabled';
  if (!res.ok) {
    const body = res.status === 401 ? ENGINE_KEY_REJECTED_MESSAGE : (await res.text().catch(() => '')).slice(0, 300);
    logger.warn({ documentId, status: res.status, body }, '[E5] El motor no renovó el sello de archivo');
    return res.status >= 500 ? 'engine-unavailable' : 'failed';
  }
  const renewed = Buffer.from(await res.arrayBuffer());
  // Revisión incremental: el archivo nuevo empieza exactamente por el anterior
  if (renewed.length <= current.length || !renewed.subarray(0, current.length).equals(current)) {
    logger.error({ documentId }, '[E5] La renovación no es una revisión incremental del PDF: se descarta');
    return 'failed';
  }
  const { archiveExpiresAt } = parsePadesHeaders(res.headers);
  // Sin la caducidad nueva se conserva la anterior: guardar null sacaría el documento de la renovación para siempre
  if (!archiveExpiresAt) logger.warn({ documentId }, '[E5] El motor no informó de la caducidad del nuevo sello de archivo: se conserva la anterior');
  const newHash = sha256(renewed);
  const previousHashes = parseHashList(doc.previousPdfSha256s);
  const previous = [...previousHashes, ...(doc.signedPdfSha256 ? [doc.signedPdfSha256] : [])];

  // Escritura atómica: archivo temporal en la misma carpeta, y renombrado DESPUÉS de confirmar la BD. Si fallara
  // el commit, el archivo seguiría siendo el anterior y coincidiría con la huella registrada (antes, renombrar
  // dentro de la transacción podía dejar el archivo nuevo con la huella vieja y bloquear las renovaciones futuras).
  const tmp = `${file}.renew-${crypto.randomUUID()}`;
  await fs.promises.writeFile(tmp, renewed, { flag: 'wx' });
  // T-03.3: la versión anterior se conserva junto al PDF (no se sobrescribe): <nombre>.v<N>.pdf
  const previousPaths = parsePathList(doc.previousPdfPaths);
  const versionRel = doc.signedPdfPath.replace(/\.pdf$/i, '') + `.v${previousPaths.length + 1}.pdf`;
  const versionFile = path.join(UPLOADS_DIR, versionRel);
  try {
    await fs.promises.copyFile(file, versionFile, fs.constants.COPYFILE_EXCL);
  } catch (err) {
    await fs.promises.unlink(tmp).catch(() => {});
    logger.error({ err, documentId }, '[E5] No se pudo conservar la versión anterior del PDF: no se renueva');
    return 'failed';
  }
  try {
    await withAuditTransaction(doc.tenantId, async (tx) => {
      await tx.document.update({
        where: { id: doc.id },
        data: {
          signedPdfSha256: newHash, previousPdfSha256s: previous,
          previousPdfPaths: [...previousPaths, versionRel],
          padesLevel: 'B-LTA', ...(archiveExpiresAt ? { archiveExpiresAt } : {}),
        },
      });
      await appendAuditEntry(tx, {
        tenantId: doc.tenantId,
        documentId: doc.id,
        eventType: 'ARCHIVE_TIMESTAMP_RENEWED',
        operatorId: 'SYSTEM',
        description: `Sello de tiempo de archivo renovado (PAdES B-LTA). Nueva huella ${newHash.slice(0, 16)}…; caduca ${archiveExpiresAt?.toISOString().slice(0, 10) ?? 'fecha desconocida'}.`,
      });
    });
  } catch (err) {
    await fs.promises.unlink(tmp).catch(() => {});
    await fs.promises.unlink(versionFile).catch(() => {});
    logger.error({ err, documentId }, '[E5] No se pudo guardar el PDF renovado');
    return 'failed';
  }
  try {
    await fs.promises.rename(tmp, file);
  } catch (err) {
    // Muy improbable (misma carpeta). Se deshace la huella para que BD y archivo vuelvan a coincidir; la entrada de
    // auditoría ya confirmada queda, y este error del log la desmiente
    await fs.promises.unlink(tmp).catch(() => {});
    await prisma.document.update({
      where: { id: doc.id },
      data: {
        signedPdfSha256: doc.signedPdfSha256,
        previousPdfSha256s: reuseJson(doc.previousPdfSha256s),
        previousPdfPaths: reuseJson(doc.previousPdfPaths),
      },
    }).catch(e => logger.error({ err: e, documentId }, '[E5] No se pudo deshacer la huella tras fallar el renombrado'));
    logger.error({ err, documentId }, '[E5] No se pudo sustituir el PDF por el renovado: la renovación auditada no se aplicó');
    return 'failed';
  }
  return 'renewed';
}

/** Estado de UNA pasada del cron: los topes y el corte por fallos del motor valen para todos los departamentos juntos. */
interface RenewPass { renewed: number; failed: number; scanned: number; engineFailuresInARow: number; stop: boolean }

/**
 * Renueva los sellos de archivo que caducan pronto de UN departamento (T-02.3, ADR-0011), los más urgentes primero. Un
 * documento que falla no detiene ni bloquea a los demás: se pasa al siguiente (antes, el primero que fallaba cortaba
 * la tanda y, al volver a salir el primero cada noche, ninguno se renovaba). `pass` se comparte entre departamentos: la
 * pasada se para (para todos) si la TSA está desactivada, si el motor falla varias veces seguidas o al llegar a `limit`
 * renovaciones o a `limit` × 10 documentos revisados.
 */
async function renewDueArchiveTimestampsForTenant(tenantId: string, now: Date, limit: number, pass: RenewPass): Promise<void> {
  const before = new Date(now.getTime() + renewBeforeDays() * 86_400_000);
  // T-03.3: también los B-LT (nivel por defecto): su caducidad es la del certificado de la TSA del sello de firma
  const where = { tenantId, status: DOCUMENT_STATUS.COMPLETED, padesLevel: { in: ['B-LT', 'B-LTA'] }, archiveExpiresAt: { lte: before }, NOT: { filename: PURGED_FILENAME } };
  const maxScanned = limit * 10;
  const before0 = { renewed: pass.renewed, failed: pass.failed };
  // Ya revisados en esta pasada (sin cursor: los renovados cambian de fecha y salen del filtro)
  const seen: string[] = [];

  scan: while (!pass.stop && pass.renewed < limit && pass.scanned < maxScanned) {
    const page = await prisma.document.findMany({
      where: { ...where, ...(seen.length ? { id: { notIn: seen } } : {}) },
      select: { id: true },
      orderBy: [{ archiveExpiresAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    if (page.length === 0) break;

    for (const { id } of page) {
      seen.push(id);
      if (pass.renewed >= limit || pass.scanned >= maxScanned) break scan;
      pass.scanned++;
      let outcome: RenewOutcome;
      try {
        outcome = await renewArchiveTimestampUnscoped(id); // ya con el contexto del departamento
      } catch (err) {
        logger.error({ err, documentId: id }, '[E5] Error inesperado al renovar el sello de archivo');
        outcome = 'failed';
      }
      if (outcome === 'tsa-disabled') {
        logger.warn('[E5] Hay sellos de archivo por renovar pero la TSA del motor está desactivada.');
        pass.stop = true;
        break scan;
      }
      if (outcome === 'renewed') {
        pass.renewed++;
        pass.engineFailuresInARow = 0;
        continue;
      }
      pass.failed++;
      if (outcome === 'engine-unavailable' && ++pass.engineFailuresInARow >= MAX_CONSECUTIVE_ENGINE_FAILURES) {
        logger.warn(`[E5] El motor ha fallado ${pass.engineFailuresInARow} veces seguidas: se aplaza el resto de renovaciones.`);
        pass.stop = true;
        break scan;
      }
      if (outcome !== 'engine-unavailable') pass.engineFailuresInARow = 0;
    }
    if (page.length < limit) break;
  }
  if (seen.length) logger.info({ renewed: pass.renewed - before0.renewed, failed: pass.failed - before0.failed, tenantId }, '[E5] Renovación de sellos de archivo');
}

/**
 * Renueva los sellos de archivo que caducan pronto, departamento a departamento (ADR-0011). `limit` y el corte por fallos
 * del motor son de toda la pasada, no de cada departamento: con el motor caído se insiste 3 veces en total, no 3 por departamento.
 */
export const renewDueArchiveTimestamps = async (now: Date = new Date(), limit = 50): Promise<{ renewed: number; failed: number }> => {
  const pass: RenewPass = { renewed: 0, failed: 0, scanned: 0, engineFailuresInARow: 0, stop: false };
  await forEachTenant('cron: renovación de sellos de archivo', async (t) => {
    if (!pass.stop) await renewDueArchiveTimestampsForTenant(t.id, now, limit, pass);
  });
  return { renewed: pass.renewed, failed: pass.failed };
};
/** Trabajo global (ADR-0011): se ejecuta con el rol app_superadmin. */
export const renewArchiveTimestamp: typeof renewArchiveTimestampUnscoped = (...args) => runAsSystem('renovación del sello de archivo de un documento', () => renewArchiveTimestampUnscoped(...args));
