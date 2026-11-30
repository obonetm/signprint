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
  /**
   * Solo mutaciones antiguas (anteriores a ADR-0016): el cuerpo de la firma en claro. Las nuevas lo llevan vacío y
   * todo va en `sealed`. Las antiguas se sellan al volver la red (`sealLegacyPending`).
   */
  payload: string;
  /** ADR-0016: sobre sellado para el servidor (JSON de SealedEnvelope). La tablet no puede abrirlo. */
  sealed?: string;
  /** ISO 8601 timestamp of when the mutation was created */
  createdAt: string;
  /** Number of sync attempts so far */
  retries: number;
  /** Departamento al que pertenece la mutación (el Service Worker no puede leer localStorage) */
  tenantId?: string;
  /** Profesional que firmó: su token es el único que puede reenviar la firma (el servidor lo exige) */
  operatorId?: string;
  /** JWT con el que reenviar la mutación; la página lo renueva al volver a iniciar sesión */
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

/** ¿La mutación es antigua (anterior a ADR-0016), con la firma y el JWT en claro? */
export const isLegacyMutation = (m: PendingMutation): boolean => !m.sealed;

/**
 * Al cerrar sesión (M5-a): las firmas SELLADAS se conservan y se envían al volver la red aunque cambie el turno
 * (ADR-0016): no contienen nada legible. Solo se borran las antiguas en claro (llevan el JWT del profesional) y los
 * JWT que quedaran en conflictos. El token de dispositivo se conserva: es del departamento, no de la persona.
 */
export async function clearSessionOfflineData(): Promise<void> {
  await db.transaction('rw', db.pendingMutations, db.conflictMutations, async () => {
    await db.pendingMutations.filter(isLegacyMutation).delete();
    await db.conflictMutations.toCollection().modify(m => { delete m.authToken; });
  });
}

/** T-07.5: tablet bloqueada o dada de baja: se borra toda la cola local (pendientes y conflictos). */
export async function wipeOfflineQueue(): Promise<void> {
  await db.transaction('rw', db.pendingMutations, db.conflictMutations, async () => {
    await db.pendingMutations.clear();
    await db.conflictMutations.clear();
  });
}
