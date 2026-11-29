/**
 * Migración de datos de SQLite a PostgreSQL (PD-02, T-02.4).
 *
 * Copia una BD SQLite de ClinicSign (la de volumes/db, al día con la última migración SQLite) a la BD PostgreSQL ya
 * migrada, tabla a tabla en orden de dependencias y en UNA transacción:
 *   1. comprueba que el origen está en la última versión SQLite y que el destino está vacío (como mucho, los datos
 *      iniciales de db-migrate, que se sustituyen);
 *   2. copia cada tabla conservando ids, fechas y estados;
 *   3. dentro de la misma transacción, compara recuentos y huellas SHA-256 por tabla (origen frente a destino) y
 *      verifica la cadena de auditoría de cada departamento con verifyAuditChainWith;
 *   4. si todo cuadra, confirma; si algo falla, deshace y el destino queda como estaba. El origen nunca se modifica.
 *
 * `--dry-run` hace todo lo anterior y siempre deshace. Es obligatorio: imprime una ficha (huella del archivo SQLite)
 * que la migración real exige con `--apply <ficha>`, así no se puede migrar un archivo que no se ha probado.
 *
 * Uso (en el contenedor db-migrate, que se conecta como app_migrator; ver la guía de IT):
 *   node dist/tools/migrate-sqlite-to-pg.js --sqlite /legacy/dev.db --dry-run
 *   node dist/tools/migrate-sqlite-to-pg.js --sqlite /legacy/dev.db --apply <ficha>
 * El informe solo contiene nombres de tabla, recuentos y huellas: ningún dato de pacientes.
 */
import crypto from 'crypto';
import fs from 'fs';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaClient as LegacyClient } from '../../node_modules/.prisma/legacy-sqlite-client';
import { verifyAuditChainWith } from '../services/audit.service';
import { importDocumentsVerbatim } from '../domain/documentState';

/** Última migración del esquema SQLite (la de prisma/legacy-sqlite/schema.prisma). */
export const LAST_SQLITE_MIGRATION = '20261129120000_pending_seal_and_pdf_versions';

/** Tablas en orden de dependencias (padres antes que hijos) y su clave primaria. */
export const TABLES: ReadonlyArray<{ model: string; key: readonly string[] }> = [
  { model: 'tenant', key: ['id'] },
  { model: 'superAdmin', key: ['id'] },
  { model: 'globalTemplate', key: ['id'] },
  { model: 'template', key: ['id'] },
  { model: 'templateRule', key: ['id'] },
  { model: 'user', key: ['id'] },
  { model: 'setting', key: ['tenantId', 'key'] },
  { model: 'deviceMapping', key: ['id'] },
  { model: 'device', key: ['id'] },
  { model: 'apiKey', key: ['id'] },
  { model: 'webhook', key: ['id'] },
  { model: 'biometricKey', key: ['id'] },
  { model: 'document', key: ['id'] },
  { model: 'signatureSlot', key: ['id'] },
  { model: 'pendingSeal', key: ['id'] },
  { model: 'auditLog', key: ['id'] },
  { model: 'webhookDelivery', key: ['id'] },
];

type Row = Record<string, unknown>;
/** Lo que se usa de cada modelo, igual en los dos clientes (los tipos generados no comparten interfaz). */
interface Delegate {
  findMany(): PromiseLike<Row[]>;
  count(): PromiseLike<number>;
  createMany(args: { data: Row[] }): PromiseLike<{ count: number }>;
}
const delegate = (client: unknown, model: string): Delegate => (client as Record<string, Delegate>)[model];

export interface TableReport { table: string; source: number; target: number; sourceHash: string; targetHash: string; ok: boolean }
export interface MigrationReport {
  dryRun: boolean;
  committed: boolean;
  token: string;
  tables: TableReport[];
  chains: Array<{ tenantId: string; ok: boolean; checked: number; reason?: string }>;
  ok: boolean;
}

export class MigrationError extends Error {}

/** Huella de una tabla: filas en forma canónica (claves ordenadas, fechas ISO) y ordenadas por su clave primaria. */
export function tableHash(rows: Row[], key: readonly string[]): string {
  const canon = (v: unknown): unknown => (v instanceof Date ? v.toISOString() : v);
  const lines = rows
    .map(r => ({ k: key.map(c => String(r[c])).join('\u0000'), line: JSON.stringify(Object.keys(r).sort().map(c => [c, canon(r[c])])) }))
    // Orden binario en JS: SQLite y PostgreSQL ordenan los textos con colaciones distintas
    .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
    .map(x => x.line);
  return crypto.createHash('sha256').update(lines.join('\n')).digest('hex');
}

/** Ficha de un archivo SQLite: los primeros 16 caracteres de su SHA-256. */
export function fileToken(path: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(path)).digest('hex').slice(0, 16);
}

const ROLLBACK = Symbol('dry-run');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Columnas uuid en PostgreSQL: un valor que no lo sea haría fallar la copia; se detecta antes, con un mensaje claro. */
const UUID_COLUMNS = ['tenantId', 'documentId', 'templateId', 'webhookId', 'revokesDocumentId', 'revokedByDocumentId'];

export async function migrateSqliteToPg(opts: { sqlitePath: string; dryRun: boolean; apply?: string; target: PrismaClient }): Promise<MigrationReport> {
  if (!fs.existsSync(opts.sqlitePath)) throw new MigrationError(`No existe el archivo SQLite ${opts.sqlitePath}.`);
  const token = fileToken(opts.sqlitePath);
  if (!opts.dryRun && opts.apply !== token) {
    throw new MigrationError('Ejecute antes --dry-run con este mismo archivo y pase la ficha que imprime con --apply <ficha>.');
  }

  const legacy = new LegacyClient({ datasourceUrl: `file:${opts.sqlitePath}` });
  try {
    const applied = await legacy.$queryRaw<{ migration_name: string }[]>`
      SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name DESC LIMIT 1`;
    if (applied[0]?.migration_name !== LAST_SQLITE_MIGRATION) {
      throw new MigrationError(`La BD SQLite no está en la última versión (${applied[0]?.migration_name ?? 'sin migraciones'}); `
        + `arranque una vez la última versión con SQLite para actualizarla y repita (se espera ${LAST_SQLITE_MIGRATION}).`);
    }

    // Origen completo en memoria (volúmenes de un hospital: miles de filas, no millones; los PDF van aparte)
    const source = new Map<string, Row[]>();
    for (const t of TABLES) source.set(t.model, await delegate(legacy, t.model).findMany());
    for (const t of TABLES) {
      for (const row of source.get(t.model)!) {
        for (const col of ['id', ...UUID_COLUMNS]) {
          const v = row[col];
          if (col === 'id' && t.model === 'device') continue;   // Device.id lo genera la tablet: sigue siendo texto
          if (typeof v === 'string' && !UUID_RE.test(v)) {
            throw new MigrationError(`${t.model}.${col} tiene un valor que no es un UUID (fila con clave ${t.key.map(k => String(row[k])).join('/')}).`);
          }
        }
      }
    }

    const report: MigrationReport = { dryRun: opts.dryRun, committed: false, token, tables: [], chains: [], ok: false };
    try {
      await opts.target.$transaction(async (tx) => {
        // Destino vacío o solo con los datos iniciales de db-migrate (sin documentos, como mucho un departamento)
        const [documents, tenants] = await Promise.all([tx.document.count(), tx.tenant.count()]);
        if (documents > 0 || tenants > 1) {
          throw new MigrationError(`El destino ya tiene datos (${tenants} departamentos, ${documents} documentos): la migración solo se hace sobre una BD nueva.`);
        }
        await tx.$executeRawUnsafe('TRUNCATE "WebhookDelivery", "AuditLog", "PendingSeal", "SignatureSlot", "Document", "BiometricKey", "Webhook", "ApiKey", "Device", "DeviceMapping", "Setting", "User", "TemplateRule", "Template", "GlobalTemplate", "SuperAdmin", "Tenant" CASCADE');

        for (const t of TABLES) {
          const rows = source.get(t.model)!;
          for (let i = 0; i < rows.length; i += 500) {
            const chunk = rows.slice(i, i + 500);
            if (t.model === 'document') await importDocumentsVerbatim(tx, chunk as Prisma.DocumentCreateManyInput[]);
            else await delegate(tx, t.model).createMany({ data: chunk });
          }
        }

        for (const t of TABLES) {
          const src = source.get(t.model)!;
          const dst = await delegate(tx, t.model).findMany();
          const sourceHash = tableHash(src, t.key);
          const targetHash = tableHash(dst, t.key);
          report.tables.push({ table: t.model, source: src.length, target: dst.length, sourceHash, targetHash, ok: src.length === dst.length && sourceHash === targetHash });
        }
        for (const { id } of await tx.tenant.findMany({ select: { id: true } })) {
          const chain = await verifyAuditChainWith(tx, id);
          report.chains.push({ tenantId: id, ok: chain.ok, checked: chain.checked, reason: chain.firstBroken?.reason });
        }
        report.ok = report.tables.every(t => t.ok) && report.chains.every(c => c.ok);
        if (!report.ok) throw new MigrationError('La verificación no cuadra: no se confirma nada (ver el informe).');
        if (opts.dryRun) throw ROLLBACK;
      }, { timeout: 30 * 60_000, maxWait: 60_000 });
      report.committed = true;
    } catch (err) {
      if (err !== ROLLBACK && !(err instanceof MigrationError && report.tables.length > 0)) throw err;
    }
    return report;
  } finally {
    await legacy.$disconnect();
  }
}

function printReport(r: MigrationReport): void {
  const out = (s: string) => process.stdout.write(`${s}\n`);
  out(`Migración SQLite → PostgreSQL ${r.dryRun ? '(PRUEBA: no se confirma nada)' : ''}`);
  for (const t of r.tables) out(`  ${t.ok ? '✓' : '✗'} ${t.table.padEnd(16)} origen ${String(t.source).padStart(6)}  destino ${String(t.target).padStart(6)}  ${t.ok ? t.sourceHash.slice(0, 12) : `${t.sourceHash.slice(0, 12)} ≠ ${t.targetHash.slice(0, 12)}`}`);
  for (const c of r.chains) out(`  ${c.ok ? '✓' : '✗'} cadena de auditoría ${c.tenantId}: ${c.checked} registros${c.ok ? '' : ` (${c.reason})`}`);
  if (!r.ok) out('Resultado: NO CUADRA. No se ha confirmado nada; el destino queda como estaba.');
  else if (r.dryRun) out(`Resultado: todo cuadra. Para migrar de verdad: --apply ${r.token}`);
  else out('Resultado: migración confirmada.');
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const value = (flag: string) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const sqlitePath = value('--sqlite');
  const dryRun = args.includes('--dry-run');
  const apply = value('--apply');
  if (!sqlitePath || dryRun === Boolean(apply)) {
    process.stderr.write('Uso: migrate-sqlite-to-pg --sqlite <archivo.db> (--dry-run | --apply <ficha>)\n');
    process.exit(2);
  }
  const target = new PrismaClient();
  migrateSqliteToPg({ sqlitePath, dryRun, apply, target })
    .then(r => { printReport(r); process.exitCode = r.ok ? 0 : 1; })
    .catch(err => { process.stderr.write(`ERROR: ${err instanceof Error ? err.message : String(err)}\n`); process.exitCode = 1; })
    .finally(() => target.$disconnect());
}
