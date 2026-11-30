import { runAsTenant } from '../../lib/tenant-context';
import '../test-db';
import fs from 'fs';
import path from 'path';
import ts from 'typescript';
import { removeTestDb } from '../test-db';
import { api, deviceTokenOf, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor, jsonOf } from '../helpers';
import appPrisma from '../../lib/prisma';
import {
  actorForRole, canTransition, createDocument, CREATION_EVENTS, DOCUMENT_ACTOR_KINDS, DOCUMENT_EVENTS, DOCUMENT_STATES,
  DOCUMENT_TRANSITIONS, DocumentTransitionError, FINAL_DOCUMENT_STATES, resolveTransition, transition,
  TRANSITION_FORBIDDEN, TRANSITION_NOT_ALLOWED,
  type DocumentActorKind, type DocumentEvent, type TransitionData,
} from '../../domain/documentState';
import { DOCUMENT_STATUS, isReservedOperatorId, LOCAL_AGENT_OPERATOR_ID, type DocumentStatus } from '../../constants';
import { verifyAuditChain, withAuditTransaction } from '../../services/audit.service';
import { expirePendingDocuments } from '../../services/cron.service';
import { SocketService } from '../../services/socket.service';
import { SignatureService } from '../../services/signature.service';
import { TsaService } from '../../services/tsa.service';
import { DocumentService } from '../../modules/documents/document.service';
import type { Test } from 'supertest';

// El motor Python no forma parte del test: la firma devuelve un PDF cualquiera
jest.mock('../../services/tsa.service', () => ({
  TsaService: { flattenAndSignPdf: jest.fn().mockResolvedValue({ pdf: Buffer.from('%PDF-1.4 firmado T-00.6'), timestamp: 'STAMPED' }) },
}));

/**
 * T-00.6 · Máquina de estados del documento (docs/contracts/estados-documento.md).
 *
 * La especificación de este test se escribe aquí a mano (no se deriva del módulo): si alguien cambia la tabla de
 * `domain/documentState.ts`, este test falla y obliga a revisar el cambio (un estado nuevo exige un ADR).
 */

// ── Especificación ──────────────────────────────────────────────────────────
// ADR-0010: PENDING_TIMESTAMP (pendiente de sello de tiempo) y SEAL_ERROR (error de sellado)
const STATES = ['PENDING', 'PROCESSING', 'COMPLETED', 'CANCELLED', 'MARKING_FOR_DELETION', 'EXPIRED', 'PENDING_TIMESTAMP', 'SEAL_ERROR'];
const EVENTS = ['UPLOAD', 'CREATE_REVOCATION', 'CLAIM', 'RELEASE', 'RELEASE_STALE_LOCK', 'SIGN', 'CANCEL', 'MARK_EXPIRED', 'EXPIRE', 'SEAL_PENDING', 'SEAL_COMPLETED', 'SEAL_FAILED', 'SEAL_RETRY'];
const ACTORS = ['AGENT', 'INTEGRATION', 'PROFESSIONAL', 'ADMINISTRATIVE', 'IT', 'SYSTEM'];

/** [desde (null = el documento no existe), evento, hacia, actores, evento de auditoría] */
const EXPECTED: Array<[string | null, string, string, string[], string]> = [
  [null, 'UPLOAD', 'PENDING', ['AGENT', 'INTEGRATION', 'PROFESSIONAL', 'ADMINISTRATIVE', 'IT'], 'DOCUMENT_RECEIVED'],
  [null, 'CREATE_REVOCATION', 'PENDING', ['PROFESSIONAL', 'IT'], 'DOCUMENT_RECEIVED'],
  ['PENDING', 'CLAIM', 'PROCESSING', ['PROFESSIONAL'], 'DOCUMENT_LOCKED'],
  ['PROCESSING', 'RELEASE', 'PENDING', ['PROFESSIONAL', 'IT'], 'DOCUMENT_UNLOCKED'],
  ['PROCESSING', 'RELEASE_STALE_LOCK', 'PENDING', ['SYSTEM'], 'DOCUMENT_UNLOCKED'],
  ['PROCESSING', 'SIGN', 'COMPLETED', ['PROFESSIONAL'], 'DOCUMENT_SIGNED'],
  ['PROCESSING', 'SEAL_PENDING', 'PENDING_TIMESTAMP', ['PROFESSIONAL'], 'DOCUMENT_SEAL_PENDING'],
  ['PENDING_TIMESTAMP', 'SEAL_COMPLETED', 'COMPLETED', ['SYSTEM'], 'DOCUMENT_SIGNED'],
  ['PROCESSING', 'SEAL_FAILED', 'SEAL_ERROR', ['PROFESSIONAL'], 'DOCUMENT_SEAL_FAILED'],
  ['PENDING_TIMESTAMP', 'SEAL_FAILED', 'SEAL_ERROR', ['SYSTEM'], 'DOCUMENT_SEAL_FAILED'],
  ['SEAL_ERROR', 'SEAL_RETRY', 'PENDING_TIMESTAMP', ['IT'], 'DOCUMENT_SEAL_RETRY'],
  ['PENDING', 'CANCEL', 'CANCELLED', ['IT', 'INTEGRATION'], 'DOCUMENT_CANCELLED'],
  ['PROCESSING', 'CANCEL', 'CANCELLED', ['IT'], 'DOCUMENT_CANCELLED'],
  ['PENDING', 'MARK_EXPIRED', 'MARKING_FOR_DELETION', ['SYSTEM'], 'DOCUMENT_EXPIRING'],
  ['MARKING_FOR_DELETION', 'EXPIRE', 'EXPIRED', ['SYSTEM'], 'DOCUMENT_EXPIRED'],
];

type Outcome = { allowed: true; to: string; audit: string } | { allowed: false; status: 409 | 403; code: string };

/** Lo que dice la especificación para (desde, evento, actor). */
function expected(from: string | null, event: string, actor: string): Outcome {
  if (from !== null && !STATES.includes(from)) return { allowed: false, status: 409, code: TRANSITION_NOT_ALLOWED };
  const row = EXPECTED.find(([f, e]) => f === from && e === event);
  if (!row) return { allowed: false, status: 409, code: TRANSITION_NOT_ALLOWED };
  if (!row[3].includes(actor)) return { allowed: false, status: 403, code: TRANSITION_FORBIDDEN };
  return { allowed: true, to: row[2], audit: row[4] };
}

/** Lo que decide el módulo. */
function actual(from: string | null, event: string, actor: string): Outcome {
  try {
    const rule = resolveTransition(from, event as DocumentEvent, actor as DocumentActorKind);
    return { allowed: true, to: rule.to, audit: rule.auditEventType };
  } catch (error) {
    if (!(error instanceof DocumentTransitionError)) throw error;
    return { allowed: false, status: error.statusCode as 409 | 403, code: error.code! };
  }
}

describe('T-00.6 · tabla de la máquina de estados', () => {
  it('estados, eventos y actores son exactamente los especificados', () => {
    expect([...DOCUMENT_STATES]).toEqual(STATES);
    expect([...DOCUMENT_EVENTS]).toEqual(EVENTS);
    expect([...DOCUMENT_ACTOR_KINDS]).toEqual(ACTORS);
    // El enum del dominio es el de constants.ts (espejo del frontend, Q2)
    expect([...DOCUMENT_STATES]).toEqual(Object.values(DOCUMENT_STATUS));
  });

  it('la tabla tiene exactamente las transiciones especificadas, sin duplicados', () => {
    const rows = DOCUMENT_TRANSITIONS.map(r => [r.from, r.event, r.to, [...r.actors], r.auditEventType]);
    expect(rows).toEqual(EXPECTED);
    const keys = DOCUMENT_TRANSITIONS.map(r => `${r.from}|${r.event}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('solo los eventos de creación salen de «sin documento» y nunca desde un estado', () => {
    for (const r of DOCUMENT_TRANSITIONS) expect(r.from === null).toBe(CREATION_EVENTS.includes(r.event));
  });

  it('de los estados finales no sale ninguna transición y todos los no finales tienen salida', () => {
    expect([...FINAL_DOCUMENT_STATES].sort()).toEqual(['CANCELLED', 'COMPLETED', 'EXPIRED']);
    for (const s of DOCUMENT_STATES) {
      const out = DOCUMENT_TRANSITIONS.some(r => r.from === s);
      expect({ s, out }).toEqual({ s, out: !FINAL_DOCUMENT_STATES.includes(s) });
    }
  });

  it('todos los estados son alcanzables desde la creación', () => {
    const reached = new Set<string>();
    let frontier: Array<string | null> = [null];
    while (frontier.length) {
      const next = DOCUMENT_TRANSITIONS.filter(r => frontier.includes(r.from) && !reached.has(r.to)).map(r => r.to);
      next.forEach(s => reached.add(s));
      frontier = next;
    }
    expect([...reached].sort()).toEqual([...STATES].sort());
  });
});

describe('T-00.6 · actor a partir del rol autenticado (M1)', () => {
  it.each([
    ['IT', 'IT'], ['doctor', 'PROFESSIONAL'], ['nurse', 'PROFESSIONAL'], ['administrative', 'ADMINISTRATIVE'],
  ])('%s → %s', (role, kind) => {
    expect(actorForRole(role, 'OP')).toEqual({ kind, operatorId: 'OP' });
  });

  it('isReservedOperatorId reserva INGESTA-LOCAL, SYSTEM… y SUPERADMIN:… sin distinguir mayúsculas', () => {
    for (const id of ['INGESTA-LOCAL', 'Ingesta-Local', 'SYSTEM', 'SYSTEM_CRON', 'systemx', 'SUPERADMIN:x', ' superadmin:y']) expect({ id, r: isReservedOperatorId(id) }).toEqual({ id, r: true });
    for (const id of ['IT-ADMIN', 'ENFERMERO-001', 'ENF-SYSTEM', 'SUPERADMIN', 'INGESTA-LOCAL-2', 'API:HIS']) expect({ id, r: isReservedOperatorId(id) }).toEqual({ id, r: false });
  });

  it.each([[undefined], ['SUPERADMIN'], ['admin'], ['Doctor'], ['constructor'], ['__proto__'], ['']])('rol %p: 403, no se asimila a ninguno', (role) => {
    expect(() => actorForRole(role, 'OP')).toThrow(expect.objectContaining({ statusCode: 403, code: TRANSITION_FORBIDDEN }));
  });

  it('administrative solo puede subir PDF, como hoy por las rutas', () => {
    const allowed = EVENTS.filter(e => [null, ...STATES].some(f => canTransition(f, e as DocumentEvent, 'ADMINISTRATIVE')));
    expect(allowed).toEqual(['UPLOAD']);
  });
});

describe('T-00.6 · matriz completa estados × eventos × actores (decisión del módulo)', () => {
  const froms: Array<string | null> = [null, ...STATES, 'ESTADO_DESCONOCIDO'];

  describe.each(froms.map(f => [f ?? '(sin documento)', f] as const))('desde %s', (_label, from) => {
    it.each(EVENTS)('evento %s', (event) => {
      for (const actor of ACTORS) {
        const want = expected(from, event, actor);
        expect({ actor, ...actual(from, event, actor) }).toEqual({ actor, ...want });
        expect(canTransition(from, event as DocumentEvent, actor as DocumentActorKind)).toBe(want.allowed);
      }
    });
  });
});

describe('T-00.6 · transition() y createDocument() sobre la base de datos', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  const newDoc = (status: DocumentStatus, data: Record<string, unknown> = {}) =>
    prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC-T006', filename: 'matriz.pdf', status, ...data } });
  const auditsOf = (documentId: string) => prisma.auditLog.findMany({ where: { documentId }, orderBy: { chainSeq: 'asc' } });

  beforeAll(async () => {
    t = await makeTenant();
  });

  describe.each(STATES)('documento en %s', (from) => {
    it.each(EVENTS)('evento %s con cada actor', async (event) => {
      for (const actor of ACTORS) {
        const doc = await newDoc(from as DocumentStatus);
        const want = expected(from, event, actor);
        const run = () => withAuditTransaction(t.tenant.id, tx =>
          transition(tx, doc, event as DocumentEvent, { kind: actor as DocumentActorKind, operatorId: `OP-${actor}` }, { description: `Matriz ${from} ${event} ${actor}` }));

        if (want.allowed) {
          const result = await run();
          expect({ actor, from: result?.from, to: result?.to }).toEqual({ actor, from, to: want.to });
          expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).status).toBe(want.to);
          const logs = await auditsOf(doc.id);
          expect(logs.map(l => [l.eventType, l.operatorId, l.description])).toEqual([[want.audit, `OP-${actor}`, `Matriz ${from} ${event} ${actor}`]]);
          expect(result?.auditLog.id).toBe(logs[0].id);
        } else {
          await expect(run()).rejects.toMatchObject({ name: 'DocumentTransitionError', statusCode: want.status, code: want.code });
          // Rechazada: ni cambia el estado ni deja auditoría
          expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).status).toBe(from);
          expect(await auditsOf(doc.id)).toHaveLength(0);
        }
      }
    });
  });

  it.each(EVENTS)('createDocument con el evento %s y cada actor', async (event) => {
    for (const actor of ACTORS) {
      const want = expected(null, event, actor);
      const run = () => withAuditTransaction(t.tenant.id, tx => createDocument(tx, event as DocumentEvent,
        { kind: actor as DocumentActorKind, operatorId: `OP-${actor}` },
        { tenantId: t.tenant.id, originPc: 'PC-T006', filename: `crear-${event}-${actor}.pdf` }, `Creado por ${actor}`));
      if (want.allowed) {
        const { created, auditLog } = await run();
        expect(created.status).toBe(want.to);
        expect(auditLog).toMatchObject({ documentId: created.id, eventType: want.audit, operatorId: `OP-${actor}`, description: `Creado por ${actor}` });
      } else {
        await expect(run()).rejects.toMatchObject({ statusCode: want.status, code: want.code });
        expect(await prisma.document.count({ where: { filename: `crear-${event}-${actor}.pdf` } })).toBe(0);
      }
    }
  });

  it('un estado fuera del enum (objeto en memoria; la BD ya no admite filas así) se rechaza sin tocar la fila', async () => {
    const real = await newDoc('PENDING');
    const doc = { ...real, status: 'LEGACY_DESCONOCIDO' as unknown as DocumentStatus };
    for (const event of EVENTS) {
      await expect(withAuditTransaction(t.tenant.id, tx => transition(tx, doc, event as DocumentEvent, { kind: 'SYSTEM', operatorId: 'X' }, { description: 'x' })))
        .rejects.toMatchObject({ statusCode: 409, code: TRANSITION_NOT_ALLOWED });
    }
    expect((await prisma.document.findUniqueOrThrow({ where: { id: real.id } })).status).toBe('PENDING');
  });

  it('el enum DocumentStatus de schema.prisma y de la migración 0003 tiene exactamente los valores de DOCUMENT_STATUS', () => {
    const values = (sql: string, re: RegExp) => [...(re.exec(sql)?.[1] ?? '').matchAll(/[A-Z_]+/g)].map(m => m[0]);
    const prismaDir = path.join(__dirname, '..', '..', '..', 'prisma');
    const schema = fs.readFileSync(path.join(prismaDir, 'schema.prisma'), 'utf8');
    const migration = fs.readFileSync(path.join(prismaDir, 'migrations', '0003_document_status_enum', 'migration.sql'), 'utf8');
    const want = Object.values(DOCUMENT_STATUS);
    expect(values(schema, /enum DocumentStatus \{([^}]*)\}/)).toEqual(want);
    expect(values(migration.replace(/'/g, ' '), /CREATE TYPE "DocumentStatus" AS ENUM \(([^)]*)\)/)).toEqual(want);
  });

  it('concurrencia: si el estado leído ya no es el de la BD devuelve null y no audita', async () => {
    const doc = await newDoc('PENDING');
    await prisma.document.update({ where: { id: doc.id }, data: { status: 'CANCELLED' } });   // otro proceso
    const result = await withAuditTransaction(t.tenant.id, tx => transition(tx, doc, 'CLAIM', { kind: 'PROFESSIONAL', operatorId: 'ENF' }, { description: 'x' }));
    expect(result).toBeNull();
    expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).status).toBe('CANCELLED');
    expect(await auditsOf(doc.id)).toHaveLength(0);
  });

  it('concurrencia: una condición `where` que ya no se cumple (versión) devuelve null y no escribe', async () => {
    const doc = await newDoc('PROCESSING', { version: 3 });
    const result = await withAuditTransaction(t.tenant.id, tx =>
      transition(tx, doc, 'RELEASE', { kind: 'IT', operatorId: 'IT' }, { where: { version: 2 }, data: { lockedAt: null }, description: 'x' }));
    expect(result).toBeNull();
    expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).status).toBe('PROCESSING');
  });

  it('no escribe en un documento de otro departamento aunque se pase su id', async () => {
    const other = await makeTenant();
    const foreign = await prisma.document.create({ data: { tenantId: other.tenant.id, originPc: 'PC', filename: 'ajeno.pdf' } });
    const result = await withAuditTransaction(t.tenant.id, tx =>
      transition(tx, { ...foreign, tenantId: t.tenant.id }, 'CANCEL', { kind: 'IT', operatorId: 'IT' }, { description: 'x' }));
    expect(result).toBeNull();
    expect((await prisma.document.findUniqueOrThrow({ where: { id: foreign.id } })).status).toBe('PENDING');
  });

  it('`status` no se puede colar en data ni en where (lo fija la tabla)', async () => {
    const doc = await newDoc('PENDING');
    const sneaky = { status: 'COMPLETED' } as unknown as TransitionData;
    await expect(withAuditTransaction(t.tenant.id, tx => transition(tx, doc, 'CLAIM', { kind: 'PROFESSIONAL', operatorId: 'ENF' }, { data: sneaky, description: 'x' })))
      .rejects.toThrow(/status/);
    await expect(withAuditTransaction(t.tenant.id, tx => createDocument(tx, 'UPLOAD', { kind: 'AGENT', operatorId: 'SYSTEM' },
      { tenantId: t.tenant.id, originPc: 'PC', filename: 'x.pdf', ...(sneaky as object) }, 'x'))).rejects.toThrow(/status/);
    expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).status).toBe('PENDING');
  });

  it('B2: un documento de otro departamento que la transacción de auditoría se rechaza antes de escribir', async () => {
    const other = await makeTenant();
    const foreign = await prisma.document.create({ data: { tenantId: other.tenant.id, originPc: 'PC', filename: 'ajeno-b2.pdf' } });
    await expect(withAuditTransaction(t.tenant.id, tx => transition(tx, foreign, 'CANCEL', { kind: 'IT', operatorId: 'IT' }, { description: 'x' })))
      .rejects.toThrow(/departamento/);
    await expect(withAuditTransaction(t.tenant.id, tx => createDocument(tx, 'UPLOAD', { kind: 'AGENT', operatorId: 'SYSTEM' },
      { tenantId: other.tenant.id, originPc: 'PC', filename: 'creado-ajeno-b2.pdf' }, 'x'))).rejects.toThrow(/departamento/);
    expect((await prisma.document.findUniqueOrThrow({ where: { id: foreign.id } })).status).toBe('PENDING');
    expect(await prisma.document.count({ where: { filename: 'creado-ajeno-b2.pdf' } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { tenantId: other.tenant.id } })).toBe(0);
  });

  it('B2: fuera de withAuditTransaction no hay transición (no quedaría auditada)', async () => {
    const doc = await newDoc('PENDING');
    await expect(runAsTenant(t.tenant.id, () => appPrisma.$transaction(tx => transition(tx, doc, 'CANCEL', { kind: 'IT', operatorId: 'IT' }, { description: 'x' }))))
      .rejects.toThrow(/withAuditTransaction/);
    await expect(runAsTenant(t.tenant.id, () => appPrisma.$transaction(tx => createDocument(tx, 'UPLOAD', { kind: 'AGENT', operatorId: 'SYSTEM' },
      { tenantId: t.tenant.id, originPc: 'PC', filename: 'sin-auditoria.pdf' }, 'x')))).rejects.toThrow(/withAuditTransaction/);
    expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).status).toBe('PENDING');
    expect(await prisma.document.count({ where: { filename: 'sin-auditoria.pdf' } })).toBe(0);
  });

  it.each([
    ['tenantId en data', { data: { tenantId: 'otro' } }, /tenantId/],
    ['id en data', { data: { id: 'otro' } }, /`id`/],
    ['version fijada en data', { data: { version: 99 } }, /version/],
    ['version con set en data', { data: { version: { set: 1 } } }, /version/],
    ['version con increment y algo más', { data: { version: { increment: 1, set: 1 } } }, /version/],
    ['tenantId en where', { where: { tenantId: 'otro' } }, /tenantId/],
    ['id en where', { where: { id: 'otro' } }, /`id`/],
    ['status en where', { where: { status: 'COMPLETED' } }, /status/],
  ])('B3: rechaza en tiempo de ejecución %s', async (_label, extra, message) => {
    const doc = await newDoc('PENDING');
    const options = { description: 'x', ...extra } as unknown as Parameters<typeof transition>[4];
    await expect(withAuditTransaction(t.tenant.id, tx => transition(tx, doc, 'CLAIM', { kind: 'PROFESSIONAL', operatorId: 'ENF' }, options)))
      .rejects.toThrow(message);
    expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).status).toBe('PENDING');
    expect(await auditsOf(doc.id)).toHaveLength(0);
  });

  it('B3: admite version como { increment } en data y como condición OCC en where', async () => {
    const doc = await newDoc('PENDING', { version: 4 });
    const result = await withAuditTransaction(t.tenant.id, tx => transition(tx, doc, 'CLAIM', { kind: 'PROFESSIONAL', operatorId: 'ENF' },
      { where: { version: 4 }, data: { version: { increment: 1 } }, description: 'x' }));
    expect(result?.to).toBe('PROCESSING');
    expect((await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).version).toBe(5);
  });

  it.each([['id', { id: 'fijado' }], ['version', { version: 7 }]])('B3: createDocument rechaza %s', async (key, extra) => {
    await expect(withAuditTransaction(t.tenant.id, tx => createDocument(tx, 'UPLOAD', { kind: 'AGENT', operatorId: 'SYSTEM' },
      { tenantId: t.tenant.id, originPc: 'PC', filename: `b3-${key}.pdf`, ...(extra as object) }, 'x'))).rejects.toThrow(new RegExp(key));
    expect(await prisma.document.count({ where: { filename: `b3-${key}.pdf` } })).toBe(0);
  });

  it('transition() no acepta eventos de creación', async () => {
    const doc = await newDoc('PENDING');
    await expect(withAuditTransaction(t.tenant.id, tx => transition(tx, doc, 'UPLOAD', { kind: 'AGENT', operatorId: 'SYSTEM' }, { description: 'x' })))
      .rejects.toMatchObject({ statusCode: 409, code: TRANSITION_NOT_ALLOWED });
  });

  it('la cadena de auditoría del departamento sigue íntegra tras toda la matriz', async () => {
    expect((await verifyAuditChain(t.tenant.id)).ok).toBe(true);
  });
});

// ── Guardián: nadie escribe Document.status fuera del módulo ────────────────

const UPDATE_METHODS = new Set(['update', 'updateMany', 'updateManyAndReturn']);
const CREATE_METHODS = new Set(['create', 'createMany', 'createManyAndReturn', 'upsert']);
const NESTED_WRITES = new Set(['create', 'createMany', 'update', 'updateMany', 'upsert', 'connectOrCreate']);
const RAW_SQL = /^\$(executeRaw|queryRaw)(Unsafe)?$/;

/**
 * Escrituras de `Document.status` que no pasan por el dominio, por análisis del AST (no por texto):
 *  - crear documentos (`document.create/createMany/upsert`): la creación fija el estado inicial → `createDocument()`;
 *  - `document.update/updateMany` con `status` en `data`, o con un `data` que no se puede comprobar (variable,
 *    spread de algo que no es un objeto literal, clave calculada);
 *  - escrituras anidadas desde otro modelo (`documents: { update… }`);
 *  - el modelo usado por un alias (`const m = prisma.document`), con corchetes o desestructurado: cualquier
 *    desestructuración con clave `document` (`const { document } = prisma`, `$transaction(async ({ document: d }) …)`);
 *  - SQL en bruto que menciona Document y status, y todo `$executeRaw*`/`$queryRaw*` cuyo SQL no se puede leer:
 *    argumento que no es un literal o una plantilla (variable, `Prisma.sql` guardado antes), alias o corchetes.
 */
function findDirectStatusWrites(source: string, file: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const problems: string[] = [];
  const at = (node: ts.Node, what: string) => problems.push(`${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} ${what}`);
  const keyOf = (p: ts.ObjectLiteralElementLike): string | null => {
    if (!p.name) return null;
    if (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) return p.name.text;
    return null;
  };
  const unwrap = (e: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) ? unwrap(e.expression) : e);

  /** Comprueba un objeto `data` (y los objetos literales que se le esparcen). */
  const checkData = (expr: ts.Expression): void => {
    const e = unwrap(expr);
    if (ts.isConditionalExpression(e)) { checkData(e.whenTrue); checkData(e.whenFalse); return; }
    if (!ts.isObjectLiteralExpression(e)) { at(e, '`data` de Document no literal: no se puede comprobar que no escribe status'); return; }
    for (const p of e.properties) {
      if (ts.isSpreadAssignment(p)) { checkData(p.expression); continue; }
      const key = keyOf(p);
      if (key === null) at(p, 'clave calculada en `data` de Document');
      else if (key === 'status') at(p, 'escritura directa de Document.status (use transition() de domain/documentState.ts)');
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'document') {
      const parent = node.parent;
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
        const method = parent.name.text;
        const call = parent.parent;
        if (CREATE_METHODS.has(method)) at(node, `document.${method} fuera del dominio (use createDocument() de domain/documentState.ts)`);
        else if (UPDATE_METHODS.has(method)) {
          if (!ts.isCallExpression(call) || call.expression !== parent) at(node, `document.${method} sin llamarlo directamente`);
          else {
            const args = call.arguments[0] ? unwrap(call.arguments[0]) : undefined;
            if (!args || !ts.isObjectLiteralExpression(args)) at(call, `argumentos de document.${method} no literales`);
            else {
              for (const p of args.properties) {
                if (ts.isSpreadAssignment(p)) at(p, `spread en los argumentos de document.${method}`);
                else if (keyOf(p) === 'data' && ts.isPropertyAssignment(p)) checkData(p.initializer);
                else if (keyOf(p) === 'data') at(p, '`data` abreviado en una actualización de Document');
              }
            }
          }
        }
      } else {
        at(node, 'el modelo Document se usa sin llamar directamente a un método (alias): no se puede comprobar');
      }
    }
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === 'document') {
      at(node, 'acceso al modelo Document con corchetes: no se puede comprobar');
    }
    if (ts.isPropertyAssignment(node) && ['document', 'documents'].includes(keyOf(node) ?? '')) {
      const init = unwrap(node.initializer);
      if (ts.isObjectLiteralExpression(init) && init.properties.some(p => NESTED_WRITES.has(keyOf(p) ?? ''))) {
        at(node, 'escritura anidada de Document desde otro modelo');
      }
    }
    // B1: desestructurar `document` (del cliente, de `tx` o de cualquier objeto) esconde el modelo a este análisis
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const key = node.propertyName ?? node.name;
      const name = ts.isIdentifier(key) || ts.isStringLiteral(key) ? key.text : null;
      if (name === null && !ts.isObjectBindingPattern(key) && !ts.isArrayBindingPattern(key)) at(node, 'desestructuración con clave calculada: podría ser el modelo Document');
      else if (name === 'document') at(node, 'desestructuración con clave `document`: podría ser el modelo Document (no se puede comprobar)');
    }
    if (ts.isPropertyAccessExpression(node) && RAW_SQL.test(node.name.text)) {
      const parent = node.parent;
      const sqlMentionsStatus = (text: string) => /document/i.test(text) && /status/i.test(text);
      if (ts.isTaggedTemplateExpression(parent) && parent.tag === node) {
        if (sqlMentionsStatus(parent.getText(sf))) at(node, 'SQL en bruto sobre Document.status');
      } else if (ts.isCallExpression(parent) && parent.expression === node) {
        const sql = parent.arguments[0] ? unwrap(parent.arguments[0]) : undefined;
        const readable = !!sql && (ts.isStringLiteral(sql) || ts.isNoSubstitutionTemplateLiteral(sql) || ts.isTemplateExpression(sql) || ts.isTaggedTemplateExpression(sql));
        if (!readable) at(node, `${node.name.text} con un SQL que no es un literal ni una plantilla: no se puede comprobar`);
        else if (sqlMentionsStatus(parent.getText(sf))) at(node, 'SQL en bruto sobre Document.status');
      } else {
        at(node, `${node.name.text} sin llamarlo directamente (alias): no se puede comprobar`);
      }
    }
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && RAW_SQL.test(node.argumentExpression.text)) {
      at(node, `${node.argumentExpression.text} con corchetes: no se puede comprobar`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return problems;
}

describe('T-00.6 · guardián: Document.status solo se escribe en domain/documentState.ts', () => {
  const backendDir = path.resolve(__dirname, '../../..');
  const DOMAIN = path.join('src', 'domain', 'documentState.ts');

  /** Código de producción del backend (src/ y prisma/), sin tests. */
  const sources = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) return ['__tests__', 'node_modules', 'migrations'].includes(e.name) ? [] : sources(full);
      return e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') && !e.name.endsWith('.d.ts') ? [full] : [];
    });

  it('ningún archivo fuera del módulo escribe el estado ni crea documentos', () => {
    const files = [...sources(path.join(backendDir, 'src')), ...sources(path.join(backendDir, 'prisma'))];
    expect(files.length).toBeGreaterThan(50);
    const problems = files
      .filter(f => path.relative(backendDir, f) !== DOMAIN)
      .flatMap(f => findDirectStatusWrites(fs.readFileSync(f, 'utf8'), path.relative(backendDir, f)));
    expect(problems).toEqual([]);
  });

  it('el propio módulo sí escribe (comprueba que el guardián detecta lo que debe)', () => {
    const own = findDirectStatusWrites(fs.readFileSync(path.join(backendDir, DOMAIN), 'utf8'), DOMAIN);
    expect(own.some(p => p.includes('document.create'))).toBe(true);
    expect(own.some(p => p.includes('`data` de Document no literal'))).toBe(true);   // data: { ...options.data, status }
  });

  it.each([
    ['status en data', `tx.document.updateMany({ where: { id }, data: { status: 'COMPLETED' } })`],
    ['status abreviado', `prisma.document.update({ where: { id }, data: { status } })`],
    ['status en un spread condicional', `tx.document.update({ where: { id }, data: { a: 1, ...(x ? { status: 'X' } : {}) } })`],
    ['status con comillas', `tx.document.update({ where: { id }, data: { 'status': 'X' } })`],
    ['data en una variable', `tx.document.update({ where: { id }, data: payload })`],
    ['argumentos en una variable', `tx.document.updateMany(args)`],
    ['clave calculada', `tx.document.update({ where: { id }, data: { [k]: 'X' } })`],
    ['crear', `tx.document.create({ data: { tenantId } })`],
    ['upsert', `prisma.document.upsert({ where: { id }, create: {}, update: {} })`],
    ['alias del modelo', `const m = prisma.document; await m.update({ where: { id }, data: { status: 'X' } })`],
    ['corchetes', `prisma['document'].update({ where: { id }, data: {} })`],
    ['escritura anidada', `prisma.tenant.update({ where: { id }, data: { documents: { updateMany: { where: {}, data: { status: 'X' } } } } })`],
    ['SQL en bruto', 'prisma.$executeRaw`UPDATE "Document" SET status = ${s}`'],
    ['SQL en bruto (Unsafe)', `prisma.$executeRawUnsafe('UPDATE Document SET status = ?', s)`],
    // B1 (revisión SR de la PR #10)
    ['modelo desestructurado del cliente', `const { document } = prisma; await document.update({ where: { id }, data: { status: 'X' } })`],
    ['modelo desestructurado en la transacción', `await prisma.$transaction(async ({ document: d }) => d.updateMany({ where: {}, data: { status: 'X' } }))`],
    ['SQL Unsafe en una variable', `const q = 'UPDATE Document SET status = 1'; await prisma.$executeRawUnsafe(q)`],
    ['Prisma.sql en una variable', 'const q = Prisma.sql`UPDATE "Document" SET status = ${s}`; await prisma.$executeRaw(q)'],
    ['$executeRawUnsafe con corchetes', `await prisma['$executeRawUnsafe']('UPDATE Document SET status = 1')`],
    ['$executeRaw por alias', `const run = prisma.$executeRawUnsafe; await run(q)`],
  ])('detecta: %s', (_label, code) => {
    expect(findDirectStatusWrites(code, 'muestra.ts')).not.toEqual([]);
  });

  it.each([
    ['consultas por estado', `tx.document.findMany({ where: { status: 'PENDING' } })`],
    ['condición de estado sin escribirlo', `tx.document.updateMany({ where: { id, status: 'PENDING' }, data: { templateId, version: { increment: 1 } } })`],
    ['spread condicional sin estado', `tx.document.update({ where: { id }, data: { a: 1, ...(x ? { archiveExpiresAt } : {}) } })`],
    ['estado de otros modelos', `tx.webhookDelivery.update({ where: { id }, data: { status: 'DELIVERED' } })`],
    ['relación de lectura', `prisma.auditLog.findMany({ include: { document: { select: { id: true } } } })`],
    ['SQL en bruto sin Document', 'prisma.$queryRaw`SELECT 1`'],
    ['SQL Unsafe literal sin Document', `prisma.$queryRawUnsafe('SELECT 1')`],
    ['desestructurar otra clave', `const { created, auditLog } = await createDocument(tx, e, a, d, 'x')`],
  ])('no da falsos positivos: %s', (_label, code) => {
    expect(findDirectStatusWrites(code, 'muestra.ts')).toEqual([]);
  });
});

// ── Flujos existentes: siguen funcionando y auditan ─────────────────────────

describe('T-00.6 · flujos existentes a través de la máquina de estados', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let nurse: string; let nurse2: string; let itToken: string; let adminToken: string; let apiKey: string;
  const as = (token: string) => (r: Test) => r.set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`);
  const events = async (documentId: string) =>
    (await prisma.auditLog.findMany({ where: { documentId }, orderBy: { chainSeq: 'asc' } })).map(l => [l.eventType, l.operatorId]);
  const statusOf = async (id: string) => (await prisma.document.findUniqueOrThrow({ where: { id } })).status;
  const pdfDoc = async (data: Record<string, unknown> = {}) => {
    const rel = `${t.tenant.id}/pending/t006-${Math.random().toString(36).slice(2)}.pdf`;
    fs.mkdirSync(path.join(process.cwd(), 'uploads', path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(process.cwd(), 'uploads', rel), MINIMAL_PDF);
    return prisma.document.create({ data: { tenantId: t.tenant.id, originPc: 'PC-T006', filename: 'flujo.pdf', pdfFilePath: rel, ...data } });
  };
  const claim = (token: string, id: string) => as(token)(api().post(`/api/documents/${id}/claim`)).set('X-Device-Token', deviceTokenOf(token)).send({});

  beforeAll(async () => {
    t = await makeTenant();
    for (const [op, role, pin] of [['T6-ENF', 'nurse', '1357'], ['T6-ENF2', 'nurse', '2468'], ['T6-IT', 'IT', '9753'], ['T6-ADM', 'administrative', '8642']]) {
      await makeUser(t.tenant.id, role, { operatorId: op, pin });
    }
    nurse = await sessionFor(t.tenant, t.password, 'T6-ENF', '1357');
    nurse2 = await sessionFor(t.tenant, t.password, 'T6-ENF2', '2468');
    itToken = await sessionFor(t.tenant, t.password, 'T6-IT', '9753');
    adminToken = await sessionFor(t.tenant, t.password, 'T6-ADM', '8642');
    const key = await as(itToken)(api().post('/api/settings/api-keys')).send({ name: 'HIS', scopes: ['documents:create', 'documents:read'] });
    expect(key.status).toBe(201);
    apiKey = key.body.key;
    jest.spyOn(SocketService, 'emitToTenant').mockImplementation(() => {});
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    fs.rmSync(path.join(process.cwd(), 'uploads', t.tenant.id), { recursive: true, force: true });
    await prisma.$disconnect();
    removeTestDb();
  });

  it('API v1: subida (DOCUMENT_RECEIVED), no cancela mientras se firma, y cancela cuando está pendiente', async () => {
    const up = await api().post('/api/v1/documents').set('Authorization', `Bearer ${apiKey}`).attach('pdf', MINIMAL_PDF, { filename: 'his.pdf', contentType: 'application/pdf' });
    expect(up.status).toBe(201);
    const id = up.body.id as string;
    expect(await statusOf(id)).toBe('PENDING');
    expect(await events(id)).toEqual([['DOCUMENT_RECEIVED', 'API:HIS']]);

    expect((await claim(nurse, id)).status).toBe(200);
    const busy = await api().post(`/api/v1/documents/${id}/cancel`).set('Authorization', `Bearer ${apiKey}`);
    expect(busy.status).toBe(409);
    expect(busy.body.error.code).toBe('NOT_CANCELLABLE');
    expect(await statusOf(id)).toBe('PROCESSING');

    expect((await as(nurse)(api().delete(`/api/documents/${id}/claim`))).status).toBe(200);
    const cancel = await api().post(`/api/v1/documents/${id}/cancel`).set('Authorization', `Bearer ${apiKey}`);
    expect(cancel.status).toBe(200);
    expect(cancel.body.status).toBe('CANCELLED');
    expect(await events(id)).toEqual([
      ['DOCUMENT_RECEIVED', 'API:HIS'], ['DOCUMENT_LOCKED', 'T6-ENF'], ['DOCUMENT_UNLOCKED', 'T6-ENF'], ['DOCUMENT_CANCELLED', 'API:HIS'],
    ]);
  });

  it('panel: reclamar, firmar (DOCUMENT_SIGNED) y no se puede cancelar un firmado', async () => {
    const doc = await pdfDoc();
    const claimed = await claim(nurse, doc.id);
    expect(claimed.status).toBe(200);
    expect(claimed.body.auditLog).toMatchObject({ eventType: 'DOCUMENT_LOCKED', operatorId: 'T6-ENF' });
    const sign = await as(nurse)(api().post(`/api/documents/${doc.id}/sign`)).set('X-Device-Token', deviceTokenOf(nurse))
      .send({ elements: [{ tipo: 'firma', valor: 'data:image/png;base64,iVBORw0KGgo=', x: 1, y: 1, width: 10, height: 10, pagina: 1 }], version: claimed.body.document.version });
    expect(sign.status).toBe(200);
    expect(sign.body.auditLog).toMatchObject({ eventType: 'DOCUMENT_SIGNED', operatorId: 'T6-ENF' });
    expect(await statusOf(doc.id)).toBe('COMPLETED');

    const del = await as(itToken)(api().delete(`/api/documents/${doc.id}`));
    expect(del.status).toBe(409);
    expect(await statusOf(doc.id)).toBe('COMPLETED');
    expect(await events(doc.id)).toEqual([['DOCUMENT_LOCKED', 'T6-ENF'], ['DOCUMENT_SIGNED', 'T6-ENF']]);
  });

  it('IT libera el bloqueo de otro (D2) y cancela un documento en firma; otro profesional no puede liberarlo', async () => {
    const doc = await pdfDoc();
    expect((await claim(nurse, doc.id)).status).toBe(200);
    expect((await as(nurse2)(api().delete(`/api/documents/${doc.id}/claim`))).status).toBe(403);
    expect((await as(itToken)(api().delete(`/api/documents/${doc.id}/claim`))).status).toBe(200);
    expect(await statusOf(doc.id)).toBe('PENDING');

    expect((await claim(nurse, doc.id)).status).toBe(200);
    expect((await as(itToken)(api().delete(`/api/documents/${doc.id}`))).status).toBe(200);
    const row = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
    expect(row).toMatchObject({ status: 'CANCELLED', lockedByOperatorId: null, signNonceHash: null });
    expect(await events(doc.id)).toEqual([
      ['DOCUMENT_LOCKED', 'T6-ENF'], ['DOCUMENT_UNLOCKED', 'T6-IT'], ['DOCUMENT_LOCKED', 'T6-ENF'], ['DOCUMENT_CANCELLED', 'T6-IT'],
    ]);
  });

  it('D3: IT recibe 403 al reclamar; el documento sigue pendiente y puede verlo sin bloquearlo', async () => {
    const doc = await pdfDoc();
    const denied = await claim(itToken, doc.id);
    expect(denied.status).toBe(403);
    expect(await statusOf(doc.id)).toBe('PENDING');
    expect(await events(doc.id)).toEqual([]);
    // La vista previa de IT descarga el PDF sin reclamarlo: queda auditada y el documento no cambia de estado
    const preview = await as(itToken)(api().get(`/api/documents/${doc.id}/download`));
    expect(preview.status).toBe(200);
    expect(await statusOf(doc.id)).toBe('PENDING');
    expect(await events(doc.id)).toEqual([['DOCUMENT_DOWNLOADED', 'T6-IT']]);
    // Un profesional sigue pudiendo reclamarlo
    expect((await claim(nurse, doc.id)).status).toBe(200);
  });

  it('M1: administrative sube desde el panel y no reclama, libera, firma, cancela ni pide revocaciones', async () => {
    const up = await as(adminToken)(api().post('/api/documents/upload')).field('originPc', 'PC-ADM').field('filename', 'adm.pdf')
      .attach('pdf', MINIMAL_PDF, { filename: 'adm.pdf', contentType: 'application/pdf' });
    expect(up.status).toBe(201);
    const id = up.body.document.id as string;
    expect(await statusOf(id)).toBe('PENDING');
    // ADR-0009: la subida desde el panel registra el operador real del token, ya no SYSTEM
    expect(await events(id)).toEqual([['DOCUMENT_RECEIVED', 'T6-ADM']]);

    expect((await claim(adminToken, id)).status).toBe(403);
    expect((await as(adminToken)(api().delete(`/api/documents/${id}`))).status).toBe(403);
    expect((await as(adminToken)(api().post('/api/documents/revocations')).send({ documentId: id })).status).toBe(403);
    expect((await claim(nurse, id)).status).toBe(200);
    expect((await as(adminToken)(api().delete(`/api/documents/${id}/claim`))).status).toBe(403);
    expect((await as(adminToken)(api().post(`/api/documents/${id}/sign`)).set('X-Device-Token', deviceTokenOf(adminToken)).send({ elements: [] })).status).toBe(403);
    expect(await statusOf(id)).toBe('PROCESSING');
  });

  it('ADR-0009: subidas con el operador real: el agente del PC registra INGESTA-LOCAL e IT su operatorId', async () => {
    const agentKey = (await as(itToken)(api().post('/api/settings/agent-key'))).body.agentKey as string;
    expect(agentKey).toBeTruthy();
    const byAgent = await api().post('/api/documents/upload').set('X-Tenant-Id', t.tenant.id).set('X-Local-Agent-Token', agentKey)
      .field('originPc', 'PC-CLINICO').field('filename', 'agente.pdf').attach('pdf', MINIMAL_PDF, { filename: 'agente.pdf', contentType: 'application/pdf' });
    expect(byAgent.status).toBe(201);
    expect(await events(byAgent.body.document.id)).toEqual([['DOCUMENT_RECEIVED', LOCAL_AGENT_OPERATOR_ID]]);

    const byIt = await as(itToken)(api().post('/api/documents/upload')).field('originPc', 'PC-IT').field('filename', 'it.pdf')
      .attach('pdf', MINIMAL_PDF, { filename: 'it.pdf', contentType: 'application/pdf' });
    expect(byIt.status).toBe(201);
    expect(await events(byIt.body.document.id)).toEqual([['DOCUMENT_RECEIVED', 'T6-IT']]);

    // Una clave de agente incorrecta no da la marca del agente: se exige sesión (401) y no se crea nada
    const forged = await api().post('/api/documents/upload').set('X-Tenant-Id', t.tenant.id).set('X-Local-Agent-Token', 'clave-falsa')
      .field('originPc', 'PC-X').field('filename', 'falso.pdf').attach('pdf', MINIMAL_PDF, { filename: 'falso.pdf', contentType: 'application/pdf' });
    expect(forged.status).toBe(401);
  });

  it.each([
    ['INGESTA-LOCAL'], ['ingesta-local'], [' INGESTA-LOCAL '], ['SYSTEM'], ['SYSTEM_CRON'], ['system-x'], ['SUPERADMIN:root'], ['superadmin:ana'],
  ])('ADR-0009: IT no puede crear un profesional con el operatorId reservado %p', async (operatorId) => {
    const res = await as(itToken)(api().post('/api/users')).send({ operatorId, name: 'Suplantador', category: 'nurse', pin: '135790' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('RESERVED_OPERATOR_ID');
    expect(await prisma.user.count({ where: { tenantId: t.tenant.id, name: 'Suplantador' } })).toBe(0);
  });

  it('ADR-0009: los operatorId parecidos que no están reservados se siguen admitiendo', async () => {
    for (const operatorId of ['ENF-SYSTEM', 'SUPERADMIN', 'INGESTA', 'ADMIN-01']) {
      const res = await as(itToken)(api().post('/api/users')).send({ operatorId, name: `Válido ${operatorId}`, category: 'nurse', pin: '135790' });
      expect({ operatorId, status: res.status }).toEqual({ operatorId, status: 201 });
    }
  });

  it('M1: la firma toma el actor del rol autenticado (administrative, IT o sin rol: 403 antes de llamar al motor)', async () => {
    const flatten = TsaService.flattenAndSignPdf as jest.Mock;
    for (const role of ['administrative', 'IT', undefined]) {
      const doc = await pdfDoc({ status: 'PROCESSING', lockedByOperatorId: 'T6-ADM', lockedByTabletId: 'TAB-ADM', version: 2 });
      const calls = flatten.mock.calls.length;
      await expect(SignatureService.processSignature(doc.id, t.tenant.id,
        [{ tipo: 'firma', valor: 'data:image/png;base64,iVBORw0KGgo=', x: 1, y: 1, width: 10, height: 10, pagina: 1 }],
        undefined, undefined, 'T6-ADM', 'TAB-ADM', undefined, undefined, undefined, undefined, undefined, role))
        .rejects.toMatchObject({ statusCode: 403, code: TRANSITION_FORBIDDEN });
      expect(flatten.mock.calls.length).toBe(calls);
      expect(await statusOf(doc.id)).toBe('PROCESSING');
      expect(await events(doc.id)).toEqual([]);
    }
  });

  it('M1/B4: la cancelación toma el actor del rol y distingue 403 (actor que nunca cancela) de 409 (estado)', async () => {
    const pending = await pdfDoc();
    await expect(runAsTenant(t.tenant.id, () => DocumentService.deleteDocument(pending.id, t.tenant.id, actorForRole('doctor', 'T6-ENF'))))
      .rejects.toMatchObject({ statusCode: 403, code: TRANSITION_FORBIDDEN });
    await expect(runAsTenant(t.tenant.id, () => DocumentService.deleteDocument(pending.id, t.tenant.id, actorForRole('administrative', 'T6-ADM'))))
      .rejects.toMatchObject({ statusCode: 403, code: TRANSITION_FORBIDDEN });
    expect(await statusOf(pending.id)).toBe('PENDING');

    // Carrera de la API v1 (ADR-0009): la ruta vio PENDING y una tablet lo reclamó antes de cancelar → 409, no 403
    const processing = await pdfDoc({ status: 'PROCESSING' });
    await expect(runAsTenant(t.tenant.id, () => DocumentService.deleteDocument(processing.id, t.tenant.id, { kind: 'INTEGRATION', operatorId: 'API:HIS' })))
      .rejects.toMatchObject({ statusCode: 409, message: 'Conflicto de concurrencia: el documento no existe o ya no se puede cancelar.' });
    expect(await statusOf(processing.id)).toBe('PROCESSING');

    // Un firmado no se cancela: el 409 de siempre
    const completed = await pdfDoc({ status: 'COMPLETED' });
    await expect(runAsTenant(t.tenant.id, () => DocumentService.deleteDocument(completed.id, t.tenant.id, actorForRole('IT', 'T6-IT'))))
      .rejects.toMatchObject({ statusCode: 409, message: 'Conflicto de concurrencia: el documento no existe o ya no se puede cancelar.' });
    for (const d of [pending, processing, completed]) expect(await events(d.id)).toEqual([]);
  });

  it('caducidad: los dos pasos se auditan sin datos del paciente', async () => {
    const doc = await pdfDoc({
      filename: 'GARCIA LOPEZ MARIA 12345678Z.pdf',
      extractedMetadata: jsonOf({ NOMBRE: 'MARIA', APELLIDO1: 'GARCIA', DNI: '12345678Z' }),
      createdAt: new Date(Date.now() - 13 * 60 * 60 * 1000),
    });
    expect(await expirePendingDocuments()).toBeGreaterThanOrEqual(1);
    expect(await statusOf(doc.id)).toBe('EXPIRED');
    const logs = await prisma.auditLog.findMany({ where: { documentId: doc.id }, orderBy: { chainSeq: 'asc' } });
    expect(logs.map(l => [l.eventType, l.operatorId])).toEqual([['DOCUMENT_EXPIRING', 'SYSTEM_CRON'], ['DOCUMENT_EXPIRED', 'SYSTEM_CRON']]);
    for (const l of logs) expect(l.description).not.toMatch(/GARCIA|MARIA|12345678Z|\.pdf/);
  });

  it('la cadena de auditoría del departamento sigue íntegra tras los flujos', async () => {
    expect((await verifyAuditChain(t.tenant.id)).ok).toBe(true);
  });
});
