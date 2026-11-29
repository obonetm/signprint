import type { AuditLog, Document, Prisma } from '@prisma/client';
import type { DbTx } from '../lib/prisma';
import { AppError } from '../errors';
import { appendAuditEntry, currentAuditTransactionTenant, type AuditEventType } from '../services/audit.service';
import { DOCUMENT_STATUS, ROLES, type DocumentStatus } from '../constants';

/**
 * Máquina de estados del documento (T-00.6, Anexo A de docs/PLAN_REMEDIACION.md).
 *
 * ÚNICO lugar del backend que escribe `Document.status` (y que crea documentos, porque crear fija el estado
 * inicial). El resto del código cambia el estado con `transition()` y crea con `createDocument()`; el test
 * `t00-6-document-state.test.ts` falla si aparece una escritura directa fuera de este módulo.
 *
 * Cada transición:
 *   1. comprueba que (estado de origen, evento) está en la tabla y que el actor puede provocarla; si no, lanza;
 *   2. escribe el estado nuevo con una condición atómica sobre el estado de origen (más las condiciones de
 *      concurrencia que pida quien llama: versión, nonce, tablet…). Si otro proceso cambió el documento entre
 *      la lectura y la escritura no se toca nada y devuelve `null`, para que quien llama responda como hasta ahora;
 *   3. añade el evento de auditoría a la cadena de hash del departamento, en la misma transacción.
 *
 * Alcance: modela los estados y transiciones que el código usa hoy. Los estados del Anexo A que dependen de
 * tareas futuras o de ADR no aceptados (RECIBIDO/PENDIENTE_IDENTIFICACION, CONFLICTO, SELLANDO,
 * PENDIENTE_SELLO_TIEMPO, ERROR_SELLADO, ENTREGADO, RECHAZADO y PURGADO como estados) NO están aquí: ver
 * docs/historial-tareas/T-00.6.md y la subsección «Estado real» del Anexo A. Un estado nuevo exige un ADR.
 *
 * Esquema: Prisma 5 no admite `enum` en SQLite, así que `Document.status` sigue siendo `String` y la validación
 * del estado está aquí, en el dominio.
 */

// ── Estados ─────────────────────────────────────────────────────────────────
// Los valores se declaran una sola vez en `constants.ts` (`DOCUMENT_STATUS`, Q2): no tiene dependencias, lo
// importa medio backend y el frontend lleva un espejo comprobado por test. Aquí se reexportan como el enum del
// dominio. Los valores son los de la BD, la API v1 y los webhooks: no se renombran a los del Anexo A.

/** Estados del documento. Correspondencia con el Anexo A en la subsección «Estado real» del plan. */
export const DocumentState = DOCUMENT_STATUS;
export type DocumentState = DocumentStatus;

/** Todos los estados, en orden de declaración. */
export const DOCUMENT_STATES: readonly DocumentState[] = Object.values(DocumentState);

export const isDocumentState = (value: unknown): value is DocumentState =>
  typeof value === 'string' && (DOCUMENT_STATES as readonly string[]).includes(value);

/** Estados finales: ninguna transición sale de ellos. */
export const FINAL_DOCUMENT_STATES: readonly DocumentState[] = [DocumentState.COMPLETED, DocumentState.CANCELLED, DocumentState.EXPIRED];

// ── Eventos ─────────────────────────────────────────────────────────────────

export const DocumentEvent = {
  /** PDF subido por el agente, el panel o la API v1. Crea el documento. */
  UPLOAD: 'UPLOAD',
  /** B5: documento de revocación generado a partir de un consentimiento firmado. Crea el documento. */
  CREATE_REVOCATION: 'CREATE_REVOCATION',
  /** La tablet abre el documento para firmar (bloqueo). */
  CLAIM: 'CLAIM',
  /** Cerrado sin firmar: libera el bloqueo quien lo reclamó o un IT. */
  RELEASE: 'RELEASE',
  /** L5: el cron libera un bloqueo abandonado. */
  RELEASE_STALE_LOCK: 'RELEASE_STALE_LOCK',
  /** Firma recibida (incluye la negativa del paciente B4, que también se sella). */
  SIGN: 'SIGN',
  /** Anulación de un documento sin firmar. */
  CANCEL: 'CANCEL',
  /** B6: vencido el plazo de firma, se marca para borrar su PDF. */
  MARK_EXPIRED: 'MARK_EXPIRED',
  /** B6: PDF borrado; el documento queda caducado. */
  EXPIRE: 'EXPIRE',
  /** ADR-0010: ninguna TSA respondió al firmar: queda pendiente de sello (la firma ya está tomada) */
  SEAL_PENDING: 'SEAL_PENDING',
  /** ADR-0010: un reintento consiguió el sello de tiempo y la autovalidación */
  SEAL_COMPLETED: 'SEAL_COMPLETED',
  /** ADR-0010: el PDF sellado no superó la autovalidación (T-03.4) */
  SEAL_FAILED: 'SEAL_FAILED',
  /** ADR-0010: IT autoriza volver a intentar el sellado de un documento con error */
  SEAL_RETRY: 'SEAL_RETRY',
} as const;
export type DocumentEvent = typeof DocumentEvent[keyof typeof DocumentEvent];

export const DOCUMENT_EVENTS: readonly DocumentEvent[] = Object.values(DocumentEvent);

/** Eventos que crean el documento (su «estado de origen» es la ausencia de documento). */
export const CREATION_EVENTS: readonly DocumentEvent[] = [DocumentEvent.UPLOAD, DocumentEvent.CREATE_REVOCATION];

// ── Actores ─────────────────────────────────────────────────────────────────

/**
 * Quién provoca la transición. Es una segunda barrera, más gruesa que las rutas: estas siguen comprobando el
 * rol exacto (p. ej. solo doctor y nurse firman, solo IT cancela desde el panel).
 */
export const DocumentActorKind = {
  /** Agente de ingesta del PC, con la clave de su departamento. */
  AGENT: 'AGENT',
  /** Sistema externo con una clave de la API v1 (HIS). */
  INTEGRATION: 'INTEGRATION',
  /** Profesional sanitario con sesión: doctor o nurse (los que reclaman, liberan y firman en la tablet). */
  PROFESSIONAL: 'PROFESSIONAL',
  /**
   * Personal administrativo con sesión (rol `administrative`). Por las rutas, hoy solo sube PDF desde el panel
   * (`USER_ROLES`); no reclama, libera, firma, cancela ni pide revocaciones, y la tabla lo reproduce.
   */
  ADMINISTRATIVE: 'ADMINISTRATIVE',
  /** Perfil IT del departamento (o SuperAdmin suplantándolo). */
  IT: 'IT',
  /** Tareas automáticas del servidor (cron). */
  SYSTEM: 'SYSTEM',
} as const;
export type DocumentActorKind = typeof DocumentActorKind[keyof typeof DocumentActorKind];

export const DOCUMENT_ACTOR_KINDS: readonly DocumentActorKind[] = Object.values(DocumentActorKind);

export interface DocumentActor {
  kind: DocumentActorKind;
  /** Operador que queda en la auditoría (del token, nunca del cuerpo de la petición). */
  operatorId: string;
}

const ACTOR_BY_ROLE: Readonly<Record<string, DocumentActorKind>> = {
  [ROLES.IT]: DocumentActorKind.IT,          // también el SuperAdmin que suplanta a IT (checkRole le pone el rol IT)
  [ROLES.DOCTOR]: DocumentActorKind.PROFESSIONAL,
  [ROLES.NURSE]: DocumentActorKind.PROFESSIONAL,
  [ROLES.ADMINISTRATIVE]: DocumentActorKind.ADMINISTRATIVE,
};

/**
 * Actor de una sesión de usuario, a partir del rol autenticado (`req.currentUser.role`, nunca del cuerpo).
 * Un rol desconocido o ausente no se asimila a ninguno: lanza 403.
 */
export function actorForRole(role: string | undefined, operatorId: string): DocumentActor {
  const kind = role !== undefined && Object.prototype.hasOwnProperty.call(ACTOR_BY_ROLE, role) ? ACTOR_BY_ROLE[role] : undefined;
  if (!kind) throw new DocumentTransitionError('El rol de la sesión no puede cambiar el estado de los documentos.', 403, TRANSITION_FORBIDDEN);
  return { kind, operatorId };
}

/** Actor del cron (el operador de auditoría que ya usaba). */
export const SYSTEM_CRON_ACTOR: DocumentActor = { kind: DocumentActorKind.SYSTEM, operatorId: 'SYSTEM_CRON' };

// ── Tabla de transiciones ───────────────────────────────────────────────────

export interface DocumentTransitionRule {
  /** `null`: el documento aún no existe (evento de creación). */
  from: DocumentState | null;
  event: DocumentEvent;
  to: DocumentState;
  actors: readonly DocumentActorKind[];
  /** Evento de la cadena de auditoría que registra la transición. */
  auditEventType: AuditEventType;
}

const { AGENT, INTEGRATION, PROFESSIONAL, ADMINISTRATIVE, IT, SYSTEM } = DocumentActorKind;

/**
 * Transiciones permitidas. Las marcadas «Dn» no están en el Anexo A: el ADR-0009 (issue #11) las acepta como
 * comportamiento del producto, salvo D3 (decidido quitarlo, pendiente de aplicar). Detalle en docs/historial-tareas/T-00.6.md.
 */
export const DOCUMENT_TRANSITIONS: readonly DocumentTransitionRule[] = [
  // Anexo A «PDF subido por agente o API → RECIBIDO». D7: también sube el panel (cualquier rol de USER_ROLES).
  // PENDING agrupa RECIBIDO, PENDIENTE_IDENTIFICACION y LISTO_PARA_FIRMA hasta T-04.1.
  { from: null, event: DocumentEvent.UPLOAD, to: DocumentState.PENDING, actors: [AGENT, INTEGRATION, PROFESSIONAL, ADMINISTRATIVE, IT], auditEventType: 'DOCUMENT_RECEIVED' },
  // D6: el documento de revocación B5 lo genera el servidor a petición de un profesional o IT.
  { from: null, event: DocumentEvent.CREATE_REVOCATION, to: DocumentState.PENDING, actors: [PROFESSIONAL, IT], auditEventType: 'DOCUMENT_RECEIVED' },
  // Anexo A «abierto en tablet y paciente confirmado → EN_FIRMA» (profesional). D3: la ruta también admite IT. El
  // ADR-0009 decide quitárselo, pero el panel de IT de la tablet abre los documentos reclamándolos (App.tsx,
  // useClaimDocument): se mantiene hasta que se decida cómo los ve IT sin reclamarlos.
  { from: DocumentState.PENDING, event: DocumentEvent.CLAIM, to: DocumentState.PROCESSING, actors: [PROFESSIONAL, IT], auditEventType: 'DOCUMENT_LOCKED' },
  // Anexo A «cerrado sin firmar → LISTO_PARA_FIRMA» (profesional). D2: IT puede liberar el bloqueo de otro.
  { from: DocumentState.PROCESSING, event: DocumentEvent.RELEASE, to: DocumentState.PENDING, actors: [PROFESSIONAL, IT], auditEventType: 'DOCUMENT_UNLOCKED' },
  // D1: bloqueo abandonado (L5), lo libera el cron. No está en el Anexo A.
  { from: DocumentState.PROCESSING, event: DocumentEvent.RELEASE_STALE_LOCK, to: DocumentState.PENDING, actors: [SYSTEM], auditEventType: 'DOCUMENT_UNLOCKED' },
  // Anexo A «firma recibida con versión y hash correctos → FIRMADO» (dispositivo). D9: hoy la provoca la sesión
  // del profesional firmante con el token de la tablet que reclamó (H-2). Firma y sellado son síncronos: el
  // documento llega ya sellado (Anexo A SELLADO). D8: la negativa del paciente (B4) también acaba aquí.
  { from: DocumentState.PROCESSING, event: DocumentEvent.SIGN, to: DocumentState.COMPLETED, actors: [PROFESSIONAL], auditEventType: 'DOCUMENT_SIGNED' },
  // Anexo A «anulación → ANULADO» (profesional, IT). Hoy no anula el profesional: solo IT desde el panel y
  // (D4) la integración por la API v1, esta solo si nadie lo tiene abierto.
  // ADR-0010: sellado pendiente (TSA caída) y error de sellado (autovalidación)
  { from: DocumentState.PROCESSING, event: DocumentEvent.SEAL_PENDING, to: DocumentState.PENDING_TIMESTAMP, actors: [PROFESSIONAL], auditEventType: 'DOCUMENT_SEAL_PENDING' },
  { from: DocumentState.PENDING_TIMESTAMP, event: DocumentEvent.SEAL_COMPLETED, to: DocumentState.COMPLETED, actors: [SYSTEM], auditEventType: 'DOCUMENT_SIGNED' },
  { from: DocumentState.PROCESSING, event: DocumentEvent.SEAL_FAILED, to: DocumentState.SEAL_ERROR, actors: [PROFESSIONAL], auditEventType: 'DOCUMENT_SEAL_FAILED' },
  { from: DocumentState.PENDING_TIMESTAMP, event: DocumentEvent.SEAL_FAILED, to: DocumentState.SEAL_ERROR, actors: [SYSTEM], auditEventType: 'DOCUMENT_SEAL_FAILED' },
  { from: DocumentState.SEAL_ERROR, event: DocumentEvent.SEAL_RETRY, to: DocumentState.PENDING_TIMESTAMP, actors: [IT], auditEventType: 'DOCUMENT_SEAL_RETRY' },
  { from: DocumentState.PENDING, event: DocumentEvent.CANCEL, to: DocumentState.CANCELLED, actors: [IT, INTEGRATION], auditEventType: 'DOCUMENT_CANCELLED' },
  { from: DocumentState.PROCESSING, event: DocumentEvent.CANCEL, to: DocumentState.CANCELLED, actors: [IT], auditEventType: 'DOCUMENT_CANCELLED' },
  // D5: caducidad B6 en dos fases (marcar, borrar el PDF, cerrar). Ni los estados ni los eventos están en el Anexo A.
  { from: DocumentState.PENDING, event: DocumentEvent.MARK_EXPIRED, to: DocumentState.MARKING_FOR_DELETION, actors: [SYSTEM], auditEventType: 'DOCUMENT_EXPIRING' },
  { from: DocumentState.MARKING_FOR_DELETION, event: DocumentEvent.EXPIRE, to: DocumentState.EXPIRED, actors: [SYSTEM], auditEventType: 'DOCUMENT_EXPIRED' },
];

// ── Consulta de la tabla ────────────────────────────────────────────────────

export const TRANSITION_NOT_ALLOWED = 'DOCUMENT_TRANSITION_NOT_ALLOWED';
export const TRANSITION_FORBIDDEN = 'DOCUMENT_TRANSITION_FORBIDDEN';

/** Error de una transición que la tabla no permite. Los mensajes no llevan datos del documento ni del paciente. */
export class DocumentTransitionError extends AppError {
  constructor(message: string, statusCode: 409 | 403, code: typeof TRANSITION_NOT_ALLOWED | typeof TRANSITION_FORBIDDEN) {
    super(message, statusCode, code);
    this.name = 'DocumentTransitionError';
  }
}

const findRule = (from: string | null, event: DocumentEvent) =>
  DOCUMENT_TRANSITIONS.find(r => r.from === from && r.event === event);

/**
 * Regla que se aplicaría, o error si no está permitida: 409 si el evento no vale desde ese estado (o el estado
 * no es conocido) y 403 si vale pero no para ese actor.
 */
export function resolveTransition(from: string | null, event: DocumentEvent, actorKind: DocumentActorKind): DocumentTransitionRule {
  if (from !== null && !isDocumentState(from)) {
    throw new DocumentTransitionError('El documento tiene un estado no reconocido.', 409, TRANSITION_NOT_ALLOWED);
  }
  const rule = findRule(from, event);
  if (!rule) {
    throw new DocumentTransitionError(
      from === null
        ? `El evento ${event} no crea documentos.`
        : `El evento ${event} no está permitido en el estado ${from}.`,
      409, TRANSITION_NOT_ALLOWED);
  }
  if (!rule.actors.includes(actorKind)) {
    throw new DocumentTransitionError(`El actor ${actorKind} no puede provocar ${event} en el estado ${from ?? '(nuevo)'}.`, 403, TRANSITION_FORBIDDEN);
  }
  return rule;
}

/** ¿Puede este actor provocar el evento desde algún estado? (Distingue «no le toca» de «ahora no se puede».) */
export function actorMayEver(event: DocumentEvent, actorKind: DocumentActorKind): boolean {
  return DOCUMENT_TRANSITIONS.some(r => r.event === event && r.actors.includes(actorKind));
}

/** ¿Está permitida la transición? No lanza. */
export function canTransition(from: string | null, event: DocumentEvent, actorKind: DocumentActorKind): boolean {
  try {
    resolveTransition(from, event, actorKind);
    return true;
  } catch {
    return false;
  }
}

// ── Escritura ───────────────────────────────────────────────────────────────

/**
 * Campos que se escriben junto con el estado. Nunca `status` (lo fija la tabla) ni `id` o `tenantId`; `version`
 * solo como `{ increment }` (OCC). Se comprueba también en tiempo de ejecución.
 */
export type TransitionData = Omit<Prisma.DocumentUpdateManyMutationInput, 'status' | 'id' | 'tenantId' | 'version'> & {
  version?: { increment: number };
};
/** Condiciones de concurrencia adicionales (OCC). El id, el departamento y el estado de origen los pone el módulo. */
export type TransitionWhere = Omit<Prisma.DocumentWhereInput, 'id' | 'tenantId' | 'status'>;

export interface TransitionOptions {
  /** Texto del evento de auditoría. Sin datos del paciente, secretos ni vectores biométricos. */
  description: string;
  data?: TransitionData;
  where?: TransitionWhere;
}

export interface TransitionResult {
  from: DocumentState;
  to: DocumentState;
  auditLog: AuditLog;
}

/** Documento tal como lo leyó quien llama: el estado leído es el de origen de la transición. */
export interface DocumentRef {
  id: string;
  tenantId: string;
  status: string;
}

const has = (fields: object, key: string) => Object.prototype.hasOwnProperty.call(fields, key);

/** Campos que nunca se aceptan de quien llama: el estado lo fija la tabla y el id y el departamento, el módulo. */
const PROTECTED_FIELDS = ['status', 'id', 'tenantId'] as const;

function assertNoProtectedFields(fields: object | undefined, where: 'data' | 'where'): void {
  if (!fields) return;
  for (const key of PROTECTED_FIELDS) {
    if (has(fields, key)) throw new Error(`[documentState] \`${key}\` no se pasa en ${where}: lo fija el módulo de estados.`);
  }
  // `version` es la condición OCC en `where`; en `data` solo puede incrementarse
  if (where === 'data' && has(fields, 'version')) {
    const version: unknown = (fields as { version?: unknown }).version;
    const ok = typeof version === 'object' && version !== null && Object.keys(version).length === 1
      && typeof (version as { increment?: unknown }).increment === 'number';
    if (!ok) throw new Error('[documentState] `version` solo se puede incrementar ({ increment: n }).');
  }
}

/** La transacción de auditoría en curso tiene que ser la del departamento del documento. */
function assertAuditTransactionOf(tenantId: unknown): void {
  const current = currentAuditTransactionTenant();
  if (current === undefined) throw new Error('[documentState] fuera de withAuditTransaction: la transición no quedaría auditada.');
  if (typeof tenantId !== 'string' || tenantId !== current) {
    throw new Error('[documentState] el documento no es del departamento de la transacción de auditoría en curso.');
  }
}

/**
 * Aplica una transición dentro de una transacción de `withAuditTransaction` (la auditoría va en la misma
 * transacción que el cambio). Lanza `DocumentTransitionError` si la tabla no la permite. Devuelve `null` si el
 * documento ya no estaba en `doc.status` (u otra condición de `where` no se cumplía): no escribe ni audita.
 */
export async function transition(
  tx: DbTx,
  doc: DocumentRef,
  event: DocumentEvent,
  actor: DocumentActor,
  options: TransitionOptions,
): Promise<TransitionResult | null> {
  if (CREATION_EVENTS.includes(event)) {
    throw new DocumentTransitionError(`El evento ${event} crea documentos: use createDocument().`, 409, TRANSITION_NOT_ALLOWED);
  }
  assertAuditTransactionOf(doc.tenantId);
  const rule = resolveTransition(doc.status, event, actor.kind);
  assertNoProtectedFields(options.data, 'data');
  assertNoProtectedFields(options.where, 'where');

  const { count } = await tx.document.updateMany({
    where: { ...options.where, id: doc.id, tenantId: doc.tenantId, status: rule.from as DocumentState },
    data: { ...options.data, status: rule.to },
  });
  if (count === 0) return null;

  const auditLog = await appendAuditEntry(tx, {
    tenantId: doc.tenantId,
    documentId: doc.id,
    eventType: rule.auditEventType,
    operatorId: actor.operatorId,
    description: options.description,
  });
  return { from: rule.from as DocumentState, to: rule.to, auditLog };
}

/**
 * Datos del documento nuevo. Nunca `status` (el estado inicial lo fija la tabla), `id` ni `version`; `tenantId`
 * tiene que ser el de la transacción de auditoría en curso.
 */
export type NewDocumentData = Omit<Prisma.DocumentUncheckedCreateInput, 'status' | 'id' | 'version'>;

/**
 * Crea un documento en el estado inicial que fija la tabla para `event` y audita su creación, dentro de una
 * transacción de `withAuditTransaction`. Lanza `DocumentTransitionError` si el evento no crea documentos o el
 * actor no puede provocarlo.
 */
export async function createDocument(
  tx: DbTx,
  event: DocumentEvent,
  actor: DocumentActor,
  data: NewDocumentData,
  description: string,
): Promise<{ created: Document; auditLog: AuditLog }> {
  assertAuditTransactionOf(data.tenantId);
  const rule = resolveTransition(null, event, actor.kind);
  for (const key of ['status', 'id', 'version']) {
    if (has(data, key)) throw new Error(`[documentState] \`${key}\` no se pasa al crear: lo fija el módulo de estados.`);
  }

  const created = await tx.document.create({ data: { ...data, status: rule.to } });
  const auditLog = await appendAuditEntry(tx, {
    tenantId: created.tenantId,
    documentId: created.id,
    eventType: rule.auditEventType,
    operatorId: actor.operatorId,
    description,
  });
  return { created, auditLog };
}

/** Destino de `importDocumentsVerbatim`: una transacción de cualquier cliente de Prisma con acceso a Document. */
export interface DocumentImportTarget {
  document: { createMany(args: { data: Prisma.DocumentCreateManyInput[] }): PromiseLike<{ count: number }> };
}

/**
 * Importación LITERAL de documentos desde la BD SQLite anterior (PD-02, T-02.4). No es una transición: cada fila
 * conserva el estado, la versión y las fechas que tenía en origen, y su historia ya está en la cadena de auditoría
 * que se copia con ella (por eso no añade eventos). Solo la usa src/tools/migrate-sqlite-to-pg.ts, dentro de su
 * transacción, y solo sobre una BD destino vacía.
 */
export async function importDocumentsVerbatim(tx: DocumentImportTarget, rows: Prisma.DocumentCreateManyInput[]): Promise<number> {
  if (rows.length === 0) return 0;
  const { count } = await tx.document.createMany({ data: rows });
  return count;
}
