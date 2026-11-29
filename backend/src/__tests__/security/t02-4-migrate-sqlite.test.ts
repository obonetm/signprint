import { removeTestDb } from '../test-db';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { PrismaClient as LegacyClient } from '../../../node_modules/.prisma/legacy-sqlite-client';
import { prisma } from '../helpers';
import { backendRoot } from '../pg-test-utils';
import { computeAuditHash, GENESIS_HASH, verifyAuditChain } from '../../services/audit.service';
import { fileToken, LAST_SQLITE_MIGRATION, migrateSqliteToPg, MigrationError } from '../../tools/migrate-sqlite-to-pg';

/**
 * T-02.4 · Migración de datos de SQLite a PostgreSQL. Se crea una BD SQLite de ejemplo con el esquema anterior
 * (prisma/legacy-sqlite) y datos en todas las tablas, incluida una cadena de auditoría válida, y se migra a la BD
 * PostgreSQL de este archivo de test (vacía, con las migraciones aplicadas). El cliente `prisma` de helpers es
 * administrador (sin RLS), como app_migrator en db-migrate.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinicsign-legacy-'));
afterAll(async () => {
  await prisma.$disconnect();
  fs.rmSync(dir, { recursive: true, force: true });
  removeTestDb();
});

const uuid = () => crypto.randomUUID();

/** BD SQLite vacía con el esquema anterior y la última migración SQLite anotada. */
function emptyLegacyDb(name: string): string {
  const file = path.join(dir, `${name}.db`);
  execFileSync(path.join(backendRoot, 'node_modules', '.bin', 'prisma'), ['db', 'push', '--schema', 'prisma/legacy-sqlite/schema.prisma', '--skip-generate'], {
    cwd: backendRoot, stdio: 'pipe', env: { ...process.env, LEGACY_SQLITE_URL: `file:${file}`, PRISMA_HIDE_UPDATE_MESSAGE: '1' },
  });
  return file;
}

/** Datos en todas las tablas: dos departamentos, documento firmado, firmantes, webhooks y cadena de auditoría. */
async function seedLegacy(file: string, opts: { breakChain?: boolean; badTenantId?: boolean } = {}) {
  const db = new LegacyClient({ datasourceUrl: `file:${file}` });
  try {
    await db.$executeRawUnsafe('CREATE TABLE IF NOT EXISTS _prisma_migrations (id TEXT PRIMARY KEY, checksum TEXT, finished_at DATETIME, migration_name TEXT, logs TEXT, rolled_back_at DATETIME, started_at DATETIME, applied_steps_count INTEGER)');
    await db.$executeRawUnsafe(`INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES ('m', 'x', CURRENT_TIMESTAMP, '${LAST_SQLITE_MIGRATION}', CURRENT_TIMESTAMP, 1)`);

    const tenantA = opts.badTenantId ? 'departamento-antiguo' : uuid();
    const tenantB = uuid();
    await db.tenant.create({ data: { id: tenantA, name: 'Urgencias', slug: 'urgencias', password: 'hash' } });
    await db.tenant.create({ data: { id: tenantB, name: 'Pediatría', slug: 'pediatria', password: 'hash', isActive: false } });
    await db.superAdmin.create({ data: { username: 'root', password: 'hash', name: 'Root' } });
    await db.globalTemplate.create({ data: { name: 'Global', schemaJson: '[]' } });
    const template = await db.template.create({ data: { tenantId: tenantA, name: 'Consentimiento', schemaJson: '[{"type":"signature"}]', rules: { create: { keyword: 'CONSENT' } } } });
    await db.user.create({ data: { tenantId: tenantA, operatorId: 'IT-1', name: 'IT', role: 'IT', pin: 'hash', lockedUntil: new Date('2026-01-02T03:04:05.678Z') } });
    await db.setting.create({ data: { tenantId: tenantA, key: 'tsa_policy', value: 'strict' } });
    await db.deviceMapping.create({ data: { tenantId: tenantA, originPc: 'PC-1', kioskGroup: 'Planta 2' } });
    await db.device.create({ data: { id: 'TABLET-ABC123', tenantId: tenantA, kind: 'TABLET' } });
    await db.apiKey.create({ data: { tenantId: tenantA, name: 'HIS', prefix: 'clinicsign_abc', keyHash: 'h', scopes: 'documents:read', createdBy: 'IT-1' } });
    const webhook = await db.webhook.create({ data: { tenantId: tenantA, url: 'https://his.local/hook', events: 'document.signed', secretEnc: 'enc', createdBy: 'IT-1' } });
    await db.biometricKey.create({ data: { tenantId: tenantA, keyId: 'k1', publicPem: 'PEM' } });
    const doc = await db.document.create({
      data: {
        tenantId: tenantA, originPc: 'PC-1', filename: 'consentimiento.pdf', status: 'COMPLETED', templateId: template.id,
        signedAt: new Date('2026-03-04T05:06:07.890Z'), version: 3, extractedMetadata: '{"NHC":"123","DNI":"11223344b"}', verificationCode: 'ABCD-1234',
      },
    });
    await db.signatureSlot.create({ data: { tenantId: tenantA, documentId: doc.id, order: 1, role: 'PATIENT', status: 'SIGNED', fieldNumbers: '1' } });
    await db.pendingSeal.create({ data: { tenantId: tenantA, documentId: doc.id, payload: '{}' } });
    await db.webhookDelivery.create({ data: { tenantId: tenantA, webhookId: webhook.id, event: 'document.signed', payload: '{}' } });

    // Cadena de auditoría válida de A (como la escribe audit.service)
    let prevHash = GENESIS_HASH;
    for (let seq = 1; seq <= 5; seq++) {
      const row = {
        id: uuid(), tenantId: tenantA, documentId: seq === 3 ? doc.id : null, eventType: 'DOCUMENT_SIGNED', operatorId: 'IT-1',
        timestamp: new Date(Date.UTC(2026, 0, seq, 10, 0, 0, seq)), description: `evento ${seq}`, chainSeq: seq, prevHash,
      };
      const hash = computeAuditHash(row);
      await db.auditLog.create({ data: { ...row, hash, description: opts.breakChain && seq === 4 ? 'manipulado' : row.description } });
      prevHash = hash;
    }
    return { tenantA, tenantB, docId: doc.id };
  } finally {
    await db.$disconnect();
  }
}

const target = prisma as unknown as Parameters<typeof migrateSqliteToPg>[0]['target'];

describe('T-02.4 · migración SQLite → PostgreSQL', () => {
  let file: string;
  let ids: Awaited<ReturnType<typeof seedLegacy>>;

  beforeAll(async () => {
    file = emptyLegacyDb('origen');
    ids = await seedLegacy(file);
  });

  it('--dry-run verifica recuentos, huellas y cadena, y no deja nada en el destino', async () => {
    const r = await migrateSqliteToPg({ sqlitePath: file, dryRun: true, target });
    expect(r.ok).toBe(true);
    expect(r.committed).toBe(false);
    expect(r.tables).toHaveLength(17);
    expect(r.tables.every(t => t.ok && t.source === t.target)).toBe(true);
    expect(r.tables.find(t => t.table === 'auditLog')?.source).toBe(5);
    expect(r.chains.find(c => c.tenantId === ids.tenantA)).toMatchObject({ ok: true, checked: 5 });
    expect(r.token).toBe(fileToken(file));
    expect(await prisma.tenant.count()).toBe(0);
  });

  it('la migración real exige la ficha del --dry-run de ese mismo archivo', async () => {
    await expect(migrateSqliteToPg({ sqlitePath: file, dryRun: false, target })).rejects.toBeInstanceOf(MigrationError);
    await expect(migrateSqliteToPg({ sqlitePath: file, dryRun: false, apply: '0'.repeat(16), target })).rejects.toThrow(/--dry-run/);
    expect(await prisma.tenant.count()).toBe(0);
  });

  it('con la ficha migra todo, conserva estados, fechas e ids, y la cadena sigue íntegra en PostgreSQL', async () => {
    const r = await migrateSqliteToPg({ sqlitePath: file, dryRun: false, apply: fileToken(file), target });
    expect(r).toMatchObject({ ok: true, committed: true });

    const doc = await prisma.document.findUniqueOrThrow({ where: { id: ids.docId } });
    expect(doc).toMatchObject({ status: 'COMPLETED', version: 3, verificationCode: 'ABCD-1234' });
    expect(doc.signedAt?.toISOString()).toBe('2026-03-04T05:06:07.890Z');
    expect((await prisma.user.findFirstOrThrow({ where: { operatorId: 'IT-1' } })).lockedUntil?.toISOString()).toBe('2026-01-02T03:04:05.678Z');
    expect(await prisma.device.findUnique({ where: { id: 'TABLET-ABC123' } })).not.toBeNull();
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: ids.tenantB } })).isActive).toBe(false);
    // Con el servicio normal de la aplicación (rol app_user del departamento, RLS)
    expect(await verifyAuditChain(ids.tenantA)).toMatchObject({ ok: true, checked: 5 });
  });

  it('no migra sobre un destino con datos', async () => {
    await expect(migrateSqliteToPg({ sqlitePath: file, dryRun: true, target })).rejects.toThrow(/ya tiene datos/);
  });
});

describe('T-02.4 · origen que no cuadra', () => {
  it('una cadena de auditoría manipulada en el origen se detecta y no se confirma nada', async () => {
    await prisma.$executeRawUnsafe('TRUNCATE "WebhookDelivery", "AuditLog", "PendingSeal", "SignatureSlot", "Document", "BiometricKey", "Webhook", "ApiKey", "Device", "DeviceMapping", "Setting", "User", "TemplateRule", "Template", "GlobalTemplate", "SuperAdmin", "Tenant" CASCADE');
    const file = emptyLegacyDb('manipulado');
    const { tenantA } = await seedLegacy(file, { breakChain: true });
    const r = await migrateSqliteToPg({ sqlitePath: file, dryRun: false, apply: fileToken(file), target });
    expect(r.ok).toBe(false);
    expect(r.committed).toBe(false);
    expect(r.chains.find(c => c.tenantId === tenantA)).toMatchObject({ ok: false, reason: 'HASH_MISMATCH' });
    expect(await prisma.tenant.count()).toBe(0);
  });

  it('un id que no es un UUID se rechaza antes de copiar, con un mensaje claro', async () => {
    const file = emptyLegacyDb('id-antiguo');
    await seedLegacy(file, { badTenantId: true });
    await expect(migrateSqliteToPg({ sqlitePath: file, dryRun: true, target })).rejects.toThrow(/no es un UUID/);
  });

  it('una BD SQLite que no está en la última versión se rechaza', async () => {
    const file = emptyLegacyDb('antigua');
    const db = new LegacyClient({ datasourceUrl: `file:${file}` });
    await db.$executeRawUnsafe('CREATE TABLE _prisma_migrations (id TEXT PRIMARY KEY, finished_at DATETIME, migration_name TEXT)');
    await db.$executeRawUnsafe("INSERT INTO _prisma_migrations VALUES ('m', CURRENT_TIMESTAMP, '20261127170000_pades_lta')");
    await db.$disconnect();
    await expect(migrateSqliteToPg({ sqlitePath: file, dryRun: true, target })).rejects.toThrow(/última versión/);
  });
});
