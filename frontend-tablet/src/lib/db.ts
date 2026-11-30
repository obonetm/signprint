import Dexie, { type Table } from 'dexie';

// ── Offline document mirror ────────────────────────────────────────────────
// Subset of the Document type stored locally for offline-first access.
// When online, this is synced from the server.  When offline, the UI reads
// from here and queues mutations for later replay.

// (El modelo de OfflineDocument fue descontinuado, ahora operamos directo contra el store en red)

// ── Pending mutations (outbox pattern) ─────────────────────────────────────
// When the device is offline and the user signs a document, we queue the
// mutation here.  The sync engine replays these when connectivity returns.

export type MutationType = 'SIGN' | 'CLAIM' | 'UNCLAIM';

export interface PendingMutation {
  /** Auto-incremented local ID */
  localId?: number;
  /** Server document ID this mutation targets */
  documentId: string;
  /** Type of mutation */
  type: MutationType;
  /** Siempre vacío: la firma va en `sealed` (el campo se conserva por compatibilidad con el esquema de Dexie). */
  payload: string;
  /** ADR-0016: sobre sellado para el servidor (JSON de SealedEnvelope). La tablet no puede abrirlo. */
  sealed?: string;
  /** ISO 8601 timestamp of when the mutation was created */
  createdAt: string;
  /** Number of sync attempts so far */
  retries: number;
  /** Departamento al que pertenece la mutación (el Service Worker no puede leer localStorage) */
  tenantId?: string;
  /** Antiguo: los conflictos de versiones previas pueden conservarlo; ya no se escribe. */
  authToken?: string;
  /** Token de dispositivo de ESTA tablet: la firma solo se acepta desde la tablet que reclamó (H-2) */
  deviceToken?: string;
}

export interface ConflictMutation extends PendingMutation {
  /** Server response error message */
  error: string;
  /** Timestamp of when it was moved to conflict table */
  conflictAt: string;
}

// ── Dexie database definition ──────────────────────────────────────────────

class ClinicSignDB extends Dexie {
  pendingMutations!: Table<PendingMutation, number>;
  conflictMutations!: Table<ConflictMutation, number>;

  constructor() {
    super('ClinicSignDB');

    this.version(4).stores({
      documents: null, // Borrar tabla antigua

      // Auto-incremented localId, indexed by documentId for lookup
      pendingMutations: '++localId, documentId, type',
      conflictMutations: '++localId, documentId, type',

      offline_logs: '++id, level, context',
    });
    // AUDITORIA fase 2: la telemetría offline no la escribía nadie (utils/logger.ts no se usaba); se elimina la
    // tabla, que además podía guardar JWT. Las tablets con la versión 4 la borran al abrir la base de datos.
    this.version(5).stores({ offline_logs: null });
    // SEC-5: los conflictos ya guardados conservaban la firma completa (imágenes, DNI de los firmantes) y los
    // tokens; un conflicto no se reenvía nunca, así que se quedan solo con el documento y el motivo
    this.version(6).stores({}).upgrade(tx => tx.table('conflictMutations').toCollection().modify((m: ConflictMutation) => {
      m.payload = '';
      delete m.authToken;
      delete m.deviceToken;
    }));
  }
}

/** Singleton database instance */
export const db = new ClinicSignDB();


/** T-07.5: tablet bloqueada o dada de baja: se borra toda la cola local (pendientes y conflictos). */
export async function wipeOfflineQueue(): Promise<void> {
  await db.transaction('rw', db.pendingMutations, db.conflictMutations, async () => {
    await db.pendingMutations.clear();
    await db.conflictMutations.clear();
  });
}
