import { AsyncLocalStorage } from 'async_hooks';
import { createHash, randomUUID } from 'crypto';
import type { AuditLog, Prisma } from '@prisma/client';
import { runAsSystem, runAsTenant } from '../lib/tenant-context';
import prisma, { type DbTx } from '../lib/prisma';
import { DEFAULT_TENANT_SLUG } from '../constants';
import { logger } from '../lib/logger';
import { forwardAuditToSiem } from './siem.service';

/**
 * Registro de auditoría (M10-base + M10-integridad).
 *
 * Regla: el operador SIEMPRE sale del token (req.operatorId / currentUser) o, en un login fallido, del
 * identificador que se intentó; nunca de un campo del cuerpo que el cliente elija para "firmar" la acción.
 * Las descripciones no llevan secretos ni valores de ajustes.
 *
 * `audit()` nunca lanza: la auditoría no debe tumbar la operación que registra. Si falla, queda en el log
 * del servidor.
 *
 * Integridad (M10-integridad): cada departamento tiene una cadena de hash. Cada registro guarda su posición
 * (`chainSeq`), el hash del anterior (`prevHash`) y su propio `hash` = SHA-256 de los campos canónicos +
 * `prevHash`. Modificar, borrar o intercalar un registro rompe la cadena y `verifyAuditChain` lo detecta.
 * TODA escritura de AuditLog pasa por este servicio: `audit()` para eventos sueltos y
 * `withAuditTransaction()` + `appendAuditEntry(tx, …)` cuando el evento va en la misma transacción que el
 * cambio que registra. La escritura se serializa por departamento (cerrojo en proceso que dura hasta el
 * commit) y el índice único (tenantId, chainSeq) impide bifurcaciones aunque el cerrojo fallase.
 */

export type AuditEventType =
  | 'LOGIN_OK'
  | 'LOGIN_FAILED'
  | 'DOCUMENT_RECEIVED'
  | 'INTELLIGENCE_FAILED'
  | 'TEMPLATE_ASSIGNED'
  | 'DOCUMENT_LOCKED'
  | 'DOCUMENT_UNLOCKED'
  | 'DOCUMENT_SIGNED'
  | 'DOCUMENT_CANCELLED'
  | 'DOCUMENT_EXPIRING'          // T-00.6: vencido el plazo de firma, el documento se marca para caducar (B6)
  | 'DOCUMENT_EXPIRED'
  | 'DOCUMENT_PURGED'
  | 'DOCUMENT_DOWNLOADED'
  | 'DOCUMENT_PRINTED'
  | 'SETTING_CHANGED'
  | 'CERTIFICATE_UPLOADED'
  | 'IMPERSONATION'
  | 'AUDIT_EXPORTED'
  | 'TEST_CERTIFICATE_ACKNOWLEDGED'
  | 'AUDIT_CHAIN_SEALED'
  | 'TSA_UNAVAILABLE'
  | 'SECRET_CHANGED'
  | 'EVIDENCE_LEVEL_OVERRIDE'   // A3: firma por debajo del nivel mínimo, con justificación
  | 'BIOMETRIC_KEY_ROTATED'     // A5: nueva clave pública de custodia del vector biométrico
  | 'CONSENT_REJECTED'          // B4: el paciente o su representante deniega el consentimiento
  | 'CONSENT_REVOCATION_REQUESTED' // B5: se genera el documento de revocación (pendiente de firma)
  | 'CONSENT_REVOKED'           // B5: revocación firmada: el consentimiento del documento queda revocado
  | 'API_KEY_CREATED'           // D1: IT crea una clave de la API v1
  | 'API_KEY_REVOKED'           // D1: IT revoca una clave de la API v1
  | 'AGENT_ENROLLMENT_CODE_CREATED' // T-05.1: IT genera un código de registro de agente
  | 'AGENT_ENROLLED'            // T-05.1: un agente se registra con su código y recibe su certificado
  | 'AGENT_REVOKED'             // T-05.1: IT revoca un agente
  | 'DOCUMENT_CANCELLED'        // D1: un sistema externo cancela por la API un documento pendiente
  | 'WEBHOOK_CHANGED'           // D2: alta, cambio o baja de un webhook
  | 'DATA_SUBJECT_ACCESS'       // F3: búsqueda o exportación de los documentos de un paciente (derecho de acceso)
  | 'ARCHIVE_TIMESTAMP_RENEWED' // E5: nuevo sello de tiempo de archivo (PAdES B-LTA) en el PDF firmado
  | 'TENANT_DELETED'            // ROB-4: baja de un departamento (en la auditoría global)
  | 'TENANT_CHANGED'            // DUP-2: alta o cambio de un departamento (en la auditoría global)
  | 'DOCUMENT_SEAL_PENDING'     // ADR-0010: firmado, ninguna TSA respondió y queda pendiente de sello
  | 'DOCUMENT_SEAL_FAILED'      // ADR-0010: el PDF sellado no superó la autovalidación (T-03.4)
  | 'DOCUMENT_SEAL_RETRY'       // ADR-0010: IT autoriza reintentar el sellado
  | 'TSA_PENDING_ALERT'         // T-03.2b: un documento lleva más de 30 min esperando a la TSA
  | 'TSA_CONFIG_CHANGED'        // ADR-0017: SuperAdmin cambia las TSA o las raíces de la instalación (sin secretos, en la auditoría global)
  | 'TSA_CONNECTION_TESTED'     // ADR-0017: SuperAdmin prueba una TSA desde la pantalla (auditoría global)
  | 'LATE_TIMESTAMP_ADDED';     // ADR-0017: sello de tiempo posterior en un documento sellado sin TSA

export interface AuditEntry {
  tenantId: string;
  eventType: AuditEventType;
  operatorId: string;
  documentId?: string;
  description: string;
}

const MAX_FIELD = 200;
const MAX_DESCRIPTION = 1000;
const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max)}…` : value);

/** prevHash del primer registro de cada cadena. */
export const GENESIS_HASH = '0'.repeat(64);

type ChainFields = Pick<AuditLog, 'id' | 'tenantId' | 'eventType' | 'operatorId' | 'documentId' | 'timestamp' | 'description'> & {
  chainSeq: number;
  prevHash: string;
};

/**
 * Hash canónico de un registro. El formato (array JSON con versión) no es ambiguo: ningún campo puede
 * "desplazarse" a otro. Cambiarlo invalida todas las cadenas existentes: si hace falta, usar 'v2' y
 * aceptar ambas versiones en la verificación.
 */
export function computeAuditHash(row: ChainFields): string {
  const canonical = JSON.stringify([
    'v1',
    row.id,
    row.tenantId,
    row.chainSeq,
    row.eventType,
    row.operatorId,
    row.documentId ?? null,
    row.timestamp.toISOString(),
    row.description,
    row.prevHash,
  ]);
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

// ── Serialización por departamento ──────────────────────────────────────────
// Cola de promesas por tenant: la siguiente escritura empieza cuando la anterior ha hecho commit, así nunca
// dos transacciones leen el mismo "último hash". Es en proceso: el backend corre en un único proceso
// (un contenedor). Con varias réplicas (T-02.6) la exclusión entre procesos la da `pg_advisory_xact_lock` dentro de
// `withAuditTransaction`; el índice único (tenantId, chainSeq) sigue siendo la última red: la escritura que
// llegara tarde fallaría en lugar de bifurcar la cadena.
const tails = new Map<string, Promise<unknown>>();
const held = new AsyncLocalStorage<ReadonlySet<string>>();

export function withAuditLock<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  const current = held.getStore();
  if (current?.has(tenantId)) return fn();   // reentrante dentro del mismo flujo

  const run = (tails.get(tenantId) ?? Promise.resolve()).then(() =>
    held.run(new Set([...(current ?? []), tenantId]), fn));
  const tail = run.then(() => undefined, () => undefined);
  tails.set(tenantId, tail);
  void tail.then(() => { if (tails.get(tenantId) === tail) tails.delete(tenantId); });
  return run;
}

/**
 * Transacción con el cerrojo de auditoría del departamento tomado hasta el commit. Úsese para cualquier
 * transacción que llame a `appendAuditEntry`. Dentro no llamar a `audit()` del mismo departamento (abriría
 * otra transacción de escritura mientras esta sigue abierta).
 */
// F2: registros escritos en la transacción en curso; se envían al SIEM solo tras el commit
const committedForSiem = new AsyncLocalStorage<AuditLog[]>();

// T-00.6: departamento de la transacción de auditoría en curso (la más interna), para que el dominio compruebe
// que el documento que cambia es de ese departamento
const transactionTenant = new AsyncLocalStorage<string>();

export function withAuditTransaction<T>(tenantId: string, fn: (tx: DbTx) => Promise<T>): Promise<T> {
  const written: AuditLog[] = [];
  // Anidada (mismo departamento, mismo flujo): el cerrojo de PostgreSQL ya lo tiene la transacción externa. Pedirlo desde
  // otra conexión esperaría a la externa, que espera a esta: bloqueo para siempre.
  const nested = held.getStore()?.has(tenantId) === true;
  // La transacción es siempre de UN departamento: se ejecuta con su contexto (rol app_user, RLS, ADR-0011), aunque
  // la llame un trabajo global o SuperAdmin
  return withAuditLock(tenantId, () => committedForSiem.run(written, () => transactionTenant.run(tenantId, () =>
    runAsTenant(tenantId, () => prisma.$transaction(async (tx) => {
      // T-02.6: cerrojo entre réplicas del backend. La cola de arriba solo serializa dentro de UN proceso; este cerrojo de
      // PostgreSQL (hasta el commit) hace que dos réplicas no lean el mismo «último hash» a la vez. Es la barrera de verdad.
      if (!nested) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId}, 0))`;
      return fn(tx);
    })))))
    .then(result => { forwardAuditToSiem(written); return result; });
}

/** Departamento de la transacción de `withAuditTransaction` en curso, o `undefined` si no hay ninguna. */
export function currentAuditTransactionTenant(): string | undefined {
  return transactionTenant.getStore();
}

/** Añade un registro al final de la cadena del departamento. Exige estar dentro de `withAuditTransaction`. Lanza. */
export async function appendAuditEntry(tx: DbTx, entry: AuditEntry): Promise<AuditLog> {
  if (!held.getStore()?.has(entry.tenantId)) {
    throw new Error('[Audit] appendAuditEntry fuera de withAuditTransaction: la cadena podría bifurcarse.');
  }

  const last = await tx.auditLog.findFirst({
    where: { tenantId: entry.tenantId, chainSeq: { not: null } },
    orderBy: { chainSeq: 'desc' },
    select: { chainSeq: true, hash: true },
  });

  const row = {
    id: randomUUID(),
    tenantId: entry.tenantId,
    eventType: entry.eventType,
    operatorId: clip(String(entry.operatorId), MAX_FIELD),
    documentId: entry.documentId ?? null,
    timestamp: new Date(),
    description: clip(entry.description, MAX_DESCRIPTION),
    chainSeq: (last?.chainSeq ?? 0) + 1,
    prevHash: last?.hash ?? GENESIS_HASH,
  };
  const created = await tx.auditLog.create({ data: { ...row, hash: computeAuditHash(row) } });
  committedForSiem.getStore()?.push(created);
  return created;
}

export async function audit(entry: AuditEntry): Promise<void> {
  try {
    await withAuditTransaction(entry.tenantId, tx => appendAuditEntry(tx, entry));
  } catch (error) {
    logger.error({ err: error }, `[Audit] No se pudo registrar ${entry.eventType} (tenant ${entry.tenantId})`);
  }
}

/**
 * Eventos sin departamento propio (login de SuperAdmin): se registran en el departamento por defecto (IT).
 * Nunca lanza.
 */
export async function auditGlobal(entry: Omit<AuditEntry, 'tenantId'>): Promise<void> {
  try {
    const tenant = await runAsSystem('auditoría global: departamento por defecto', () =>
      prisma.tenant.findUnique({ where: { slug: DEFAULT_TENANT_SLUG }, select: { id: true } }));
    if (!tenant) {
      logger.error(`[Audit] No se pudo registrar ${entry.eventType}: no existe el departamento '${DEFAULT_TENANT_SLUG}'.`);
      return;
    }
    await audit({ ...entry, tenantId: tenant.id });
  } catch (error) {
    logger.error({ err: error }, `[Audit] No se pudo registrar ${entry.eventType}`);
  }
}

// ── Verificación ────────────────────────────────────────────────────────────

export type AuditChainBreakReason =
  | 'HASH_MISMATCH'        // el contenido del registro no coincide con su hash (modificado)
  | 'PREV_HASH_MISMATCH'   // no enlaza con el anterior (anterior modificado y re-hasheado, o intercalado)
  | 'SEQUENCE_GAP'         // falta un número de secuencia (registro borrado)
  | 'UNCHAINED_RECORD';    // registro sin sellar (insertado fuera del servicio, o sellado inicial pendiente)

export interface AuditChainResult {
  ok: boolean;
  /** Registros de la cadena comprobados. */
  checked: number;
  /** Último eslabón válido: anotarlo fuera del sistema permite detectar también el borrado del final. */
  head: { chainSeq: number; hash: string; timestamp: string } | null;
  firstBroken?: { id: string; chainSeq: number | null; timestamp: string; reason: AuditChainBreakReason };
}

const VERIFY_BATCH = 500;

/** Recorre la cadena del departamento y devuelve el primer registro roto. No lanza por una cadena rota. */
/** Lo mínimo que necesita la verificación de la cadena: el cliente de Prisma o una transacción suya. */
export interface AuditChainReader {
  auditLog: {
    findMany(args: { where: Prisma.AuditLogWhereInput; orderBy: Prisma.AuditLogOrderByWithRelationInput; take: number }): PromiseLike<AuditLog[]>;
    findFirst(args: { where: Prisma.AuditLogWhereInput; orderBy: Prisma.AuditLogOrderByWithRelationInput }): PromiseLike<AuditLog | null>;
  };
}

async function verifyAuditChainUnscoped(tenantId: string): Promise<AuditChainResult> {
  return verifyAuditChainWith(prisma, tenantId);
}

/** Verifica la cadena de un departamento leyendo con `db` (el cliente o una transacción ya abierta). */
export async function verifyAuditChainWith(db: AuditChainReader, tenantId: string): Promise<AuditChainResult> {
  let checked = 0;
  let expectedSeq = 1;
  let prevHash = GENESIS_HASH;
  let head: AuditChainResult['head'] = null;

  for (;;) {
    const batch = await db.auditLog.findMany({
      where: { tenantId, chainSeq: { gte: expectedSeq } },
      orderBy: { chainSeq: 'asc' },
      take: VERIFY_BATCH,
    });

    for (const row of batch) {
      const broken = (reason: AuditChainBreakReason): AuditChainResult => ({
        ok: false, checked, head,
        firstBroken: { id: row.id, chainSeq: row.chainSeq, timestamp: row.timestamp.toISOString(), reason },
      });

      if (row.chainSeq !== expectedSeq) return broken('SEQUENCE_GAP');
      if (row.prevHash !== prevHash) return broken('PREV_HASH_MISMATCH');
      const recomputed = computeAuditHash({ ...row, chainSeq: row.chainSeq, prevHash: row.prevHash });
      if (row.hash !== recomputed) return broken('HASH_MISMATCH');

      checked++;
      expectedSeq++;
      prevHash = row.hash;
      head = { chainSeq: row.chainSeq, hash: row.hash, timestamp: row.timestamp.toISOString() };
    }
    if (batch.length < VERIFY_BATCH) break;
  }

  // Ningún registro puede quedar fuera de la cadena: uno sin chainSeq, hash o prevHash se insertó por fuera del servicio
  const unchained = await db.auditLog.findFirst({
    where: { tenantId, OR: [{ chainSeq: null }, { hash: null }, { prevHash: null }] },
    orderBy: { timestamp: 'asc' },
  });
  if (unchained) {
    return {
      ok: false, checked, head,
      firstBroken: { id: unchained.id, chainSeq: unchained.chainSeq, timestamp: unchained.timestamp.toISOString(), reason: 'UNCHAINED_RECORD' },
    };
  }

  return { ok: true, checked, head };
}

/** Con el contexto del departamento que recibe (RLS, ADR-0011), se llame desde donde se llame. */
export const verifyAuditChain: typeof verifyAuditChainUnscoped = (tenantId, ...rest) => runAsTenant(tenantId, () => verifyAuditChainUnscoped(tenantId, ...rest));
