import '../test-db';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, sessionFor, prisma } from '../helpers';
import { encryptLikeTablet } from '../biometric-helpers';
import { BiometricKeyService, keyIdOf } from '../../services/biometric-key.service';
import { audit, computeAuditHash, GENESIS_HASH } from '../../services/audit.service';
import { formatSyslog } from '../../services/siem.service';
import { MAX_ATTEMPTS, WEBHOOK_EVENTS } from '../../services/webhook.service';
import { buildOpenApiSpec } from '../../services/openapi';
import { toApiDocument } from '../../services/api-document';

/**
 * T-00.8 · Contratos de docs/contracts/ (Anexo B del plan).
 *
 * 1. Cada JSON Schema es válido (draft 2020-12, modo estricto) y tiene su archivo de ejemplos: los válidos
 *    cumplen el esquema y los inválidos no.
 * 2. Los esquemas VIGENTES no se separan del código: se comprueban contra la salida real de la tablet (réplica
 *    de crypto.ts), de audit.service, del SIEM, de GET /api/audit y de los vectores de shared/contract-vectors.json.
 * 3. Los esquemas FUTUROS (Anexo B, carpeta futuro/) solo se validan a sí mismos y a sus ejemplos.
 *
 * Este test corre en el job Backend de la CI (npx jest): no hace falta tocar el flujo de trabajo.
 */

const ROOT = path.resolve(__dirname, '../../../..');
const CONTRACTS = path.join(ROOT, 'docs/contracts');
const EXAMPLES = path.join(CONTRACTS, 'examples');

const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
const schemaFiles = (dir: string) => fs.readdirSync(dir).filter(f => f.endsWith('.schema.json')).sort().map(f => path.join(dir, f));

interface ExampleCase { nombre: string; motivo?: string; def?: string; valor: unknown }
interface ExampleFile { valid: ExampleCase[]; invalid: ExampleCase[] }

function newAjv(): Ajv2020 {
  // strict: un esquema con una errata (palabra clave desconocida, tipo mal escrito) falla en lugar de ignorarse
  const ajv = new Ajv2020({ strict: true, allErrors: true, allowUnionTypes: true });
  addFormats(ajv);
  ajv.addVocabulary(['x-estado', 'x-origen']);
  return ajv;
}

const ajv = newAjv();
const vigentes = schemaFiles(CONTRACTS);
const futuros = schemaFiles(path.join(CONTRACTS, 'futuro'));
const compiled = new Map<string, ValidateFunction>();
function validatorOf(file: string, def?: string): ValidateFunction {
  const schema = readJson(file);
  const key = `${schema.$id as string}${def ? `#/$defs/${def}` : ''}`;
  if (!compiled.has(key)) compiled.set(key, def ? ajv.getSchema(`${schema.$id as string}#/$defs/${def}`)! : ajv.getSchema(schema.$id as string)!);
  return compiled.get(key)!;
}
const schemaPath = (name: string) => path.join(CONTRACTS, `${name}.schema.json`);
const errorsOf = (v: ValidateFunction) => JSON.stringify(v.errors, null, 1);

beforeAll(() => { for (const f of [...vigentes, ...futuros]) ajv.addSchema(readJson(f)); });
afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

describe('Contratos JSON Schema · estructura', () => {
  it('hay esquemas vigentes y futuros', () => {
    expect(vigentes.map(f => path.basename(f))).toEqual(['audit-event.schema.json', 'biometric-envelope-v2.schema.json', 'webhook-delivery.schema.json']);
    expect(futuros.map(f => path.basename(f))).toEqual(['audit-event-anexo-b.schema.json', 'biometric-envelope-anexo-b.schema.json', 'outbox-message.schema.json']);
  });

  it.each([...vigentes, ...futuros].map(f => [path.relative(CONTRACTS, f), f]))('%s: draft 2020-12, $id único, estado coherente con la carpeta', (_name, file) => {
    const schema = readJson(file as string);
    const futuro = path.dirname(file as string).endsWith('futuro');
    expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(schema.$id).toMatch(/^urn:clinicsign:contract:/);
    expect(schema['x-estado']).toBe(futuro ? 'futuro' : 'vigente');
    expect(Array.isArray(schema['x-origen']) && (schema['x-origen'] as unknown[]).length > 0).toBe(true);
    expect(typeof schema.description).toBe('string');
    expect(ajv.validateSchema(schema)).toBe(true);
    expect(ajv.getSchema(schema.$id as string)).toBeDefined(); // compila (referencias resueltas, modo estricto)
  });

  it('los $id son distintos entre sí', () => {
    const ids = [...vigentes, ...futuros].map(f => readJson(f).$id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('Contratos JSON Schema · ejemplos válidos e inválidos', () => {
  const pairs: Array<[string, string, string]> = [
    ...vigentes.map(f => [path.relative(CONTRACTS, f), f, path.join(EXAMPLES, path.basename(f).replace('.schema.json', '.examples.json'))] as [string, string, string]),
    ...futuros.map(f => [path.relative(CONTRACTS, f), f, path.join(EXAMPLES, 'futuro', path.basename(f).replace('.schema.json', '.examples.json'))] as [string, string, string]),
  ];

  it.each(pairs)('%s tiene archivo de ejemplos con casos válidos e inválidos', (_name, _schema, examplesFile) => {
    expect(fs.existsSync(examplesFile)).toBe(true);
    const ex = readJson(examplesFile) as unknown as ExampleFile;
    expect(ex.valid.length).toBeGreaterThanOrEqual(1);
    expect(ex.invalid.length).toBeGreaterThanOrEqual(3);
    for (const c of ex.invalid) expect(typeof c.motivo).toBe('string');
  });

  describe.each(pairs)('%s', (_name, schemaFile, examplesFile) => {
    const ex = readJson(examplesFile) as unknown as ExampleFile;
    it.each(ex.valid.map(c => [c.nombre, c] as const))('válido: %s', (_n, c) => {
      const validate = validatorOf(schemaFile, c.def);
      expect({ ok: validate(c.valor), errors: validate.errors }).toEqual({ ok: true, errors: null });
    });
    it.each(ex.invalid.map(c => [c.nombre, c] as const))('inválido: %s', (_n, c) => {
      expect(validatorOf(schemaFile, c.def)(c.valor)).toBe(false);
    });
  });
});

describe('Contrato · sobre biométrico v2 (vigente) frente al código', () => {
  const schema = () => validatorOf(schemaPath('biometric-envelope-v2'));
  const decode = (encoded: string) => JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as unknown;
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');

  it('un sobre producido como la tablet cumple el esquema y el servidor lo acepta', async () => {
    const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
    const key = { pem: publicKey.export({ type: 'spki', format: 'pem' }).toString(), keyId: keyIdOf(publicKey) };
    const binding = {
      documentId: crypto.randomUUID(),
      documentSha256: 'ab'.repeat(32),
      nonce: crypto.randomBytes(32).toString('base64url'),
      signatureSha256: ['cd'.repeat(32)],
      evidence: [{ source: 'web-pointer' as const, pointerTypes: ['pen' as const], sampleCount: 64, sampleRateHz: 59.5, pressureVaries: true, tiltAvailable: true }],
    };
    const encoded = await encryptLikeTablet({ samples: [] }, binding, key);
    const validate = schema();
    expect({ ok: validate(decode(encoded)), errors: validate.errors }).toEqual({ ok: true, errors: null });
    expect(BiometricKeyService.validateEnvelope(encoded).v).toBe(2);
  });

  it('el servidor acepta el base64 de cada ejemplo válido', () => {
    const ex = readJson(path.join(EXAMPLES, 'biometric-envelope-v2.examples.json')) as unknown as ExampleFile;
    for (const c of ex.valid) {
      expect(() => BiometricKeyService.validateEnvelope(encode(c.valor))).not.toThrow();
    }
  });

  it('los ejemplos inválidos de formato que el servidor también comprueba, el servidor los rechaza', () => {
    const ex = readJson(path.join(EXAMPLES, 'biometric-envelope-v2.examples.json')) as unknown as ExampleFile;
    // El esquema es más estricto que el servidor (que ignora campos de más y admite v1 y v2 sin keyId): solo se
    // comparan los defectos que ambos rechazan.
    const rejectedByServer = ['versión 3', 'keyId con formato del Anexo B', 'iv de 16 bytes', 'texto cifrado demasiado corto',
      'hash del PDF en mayúsculas', 'nonce de longitud incorrecta', 'lista de firmas vacía', 'hash de firma que no es SHA-256',
      'fuente de captura desconocida', 'tipo de puntero desconocido', 'cero muestras', 'frecuencia de muestreo negativa', 'sin binding'];
    const cases = ex.invalid.filter(c => rejectedByServer.includes(c.nombre));
    expect(cases).toHaveLength(rejectedByServer.length);
    for (const c of cases) expect({ nombre: c.nombre, rechazado: (() => { try { BiometricKeyService.validateEnvelope(encode(c.valor)); return false; } catch { return true; } })() }).toEqual({ nombre: c.nombre, rechazado: true });
  });

  it('los vectores compartidos (shared/contract-vectors.json) cumplen los $defs que les corresponden', () => {
    const vectors = readJson(path.join(ROOT, 'shared/contract-vectors.json')) as {
      evidence: Array<{ summary: unknown }>;
      bindingAad: Array<{ binding: { evidence: unknown[] } }>;
      signatureHashes: Array<{ hashes: string[] }>;
    };
    const evidence = validatorOf(schemaPath('biometric-envelope-v2'), 'evidenceSummary');
    const sha = validatorOf(schemaPath('biometric-envelope-v2'), 'sha256Hex');
    const summaries = [...vectors.evidence.map(e => e.summary), ...vectors.bindingAad.flatMap(b => b.binding.evidence)];
    expect(summaries.length).toBeGreaterThanOrEqual(9);
    for (const s of summaries) expect({ s, ok: evidence(s) }).toEqual({ s, ok: true });
    const hashes = vectors.signatureHashes.flatMap(s => s.hashes);
    expect(hashes.length).toBeGreaterThanOrEqual(2);
    for (const h of hashes) expect(sha(h)).toBe(true);
  });

  it('el prefijo de la AAD de los vectores es el del servidor (la AAD no es JSON y no la cubre el esquema)', () => {
    const vectors = readJson(path.join(ROOT, 'shared/contract-vectors.json')) as { constants: { bindingPrefix: string } };
    expect(vectors.constants.bindingPrefix).toBe('CLINICSIGN-BIO-v2');
  });
});

describe('Contrato · evento de auditoría (vigente) frente al código', () => {
  const root = () => validatorOf(schemaPath('audit-event'));

  it('el catálogo eventType del esquema es exactamente la unión AuditEventType de audit.service.ts', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../services/audit.service.ts'), 'utf8');
    const union = /export type AuditEventType =([\s\S]*?);/.exec(source)![1];
    const inCode = [...new Set([...union.matchAll(/'([A-Z_]+)'/g)].map(m => m[1]))].sort();
    const schema = readJson(schemaPath('audit-event')) as { $defs: { eventType: { enum: string[] } } };
    expect([...schema.$defs.eventType.enum].sort()).toEqual(inCode);
    expect(inCode.length).toBeGreaterThan(30);
  });

  it('los ejemplos de la cadena enlazan y su hash es el de computeAuditHash', () => {
    const ex = readJson(path.join(EXAMPLES, 'audit-event.examples.json')) as unknown as ExampleFile;
    const chain = ex.valid.filter(c => !c.def).map(c => c.valor as Record<string, unknown>);
    expect(chain.length).toBeGreaterThanOrEqual(2);
    let prev = GENESIS_HASH;
    for (const r of chain) {
      expect(r.prevHash).toBe(prev);
      const recomputed = computeAuditHash({
        id: r.id as string, tenantId: r.tenantId as string, eventType: r.eventType as string, operatorId: r.operatorId as string,
        documentId: r.documentId as string | null, timestamp: new Date(r.timestamp as string), description: r.description as string,
        chainSeq: r.chainSeq as number, prevHash: r.prevHash as string,
      });
      expect(r.hash).toBe(recomputed);
      prev = r.hash as string;
    }
  });

  it('los registros que escribe audit() cumplen el esquema, y GET /api/audit y el SIEM sus definiciones', async () => {
    const t = await makeTenant();
    const { user, pin } = await makeUser(t.tenant.id, 'IT');
    const token = await sessionFor(t.tenant, t.password, user.operatorId, pin);
    await audit({ tenantId: t.tenant.id, eventType: 'SETTING_CHANGED', operatorId: 'IT01', description: 'Ajuste cambiado.' });
    await audit({ tenantId: t.tenant.id, eventType: 'LOGIN_FAILED', operatorId: 'x'.repeat(250), description: 'y'.repeat(1500) });

    const rows = await prisma.auditLog.findMany({ where: { tenantId: t.tenant.id }, orderBy: { chainSeq: 'asc' } });
    expect(rows.length).toBeGreaterThanOrEqual(2);
    const validate = root();
    for (const row of rows) {
      const wire = JSON.parse(JSON.stringify(row)) as Record<string, unknown>;
      delete wire.document; delete wire.tenant;
      expect({ ok: validate(wire), errors: validate.errors }).toEqual({ ok: true, errors: null });
    }
    // recorte de campos largos: 200 + «…» y 1000 + «…» (maxLength 201 y 1001 del esquema)
    expect(rows[rows.length - 1].operatorId).toHaveLength(201);
    expect(rows[rows.length - 1].description).toHaveLength(1001);

    const res = await api().get('/api/audit').set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    const apiView = validatorOf(schemaPath('audit-event'), 'apiView');
    expect(res.body.items.length).toBeGreaterThanOrEqual(2);
    for (const item of res.body.items) expect({ ok: apiView(item), errors: apiView.errors }).toEqual({ ok: true, errors: null });

    const siem = validatorOf(schemaPath('audit-event'), 'siemMessage');
    for (const withDescription of [false, true]) {
      const line = formatSyslog(rows[0], { includeDescription: withDescription, appName: 'clinicsign' });
      const message = JSON.parse(line.slice(line.indexOf(' - {') + 3)) as unknown;
      expect({ ok: siem(message), errors: siem.errors }).toEqual({ ok: true, errors: null });
    }
  });
});

describe('Contrato · entrega de webhook (vigente) frente al código', () => {
  it('el catálogo de eventos del esquema es WEBHOOK_EVENTS y el máximo de intentos es MAX_ATTEMPTS', () => {
    const schema = readJson(schemaPath('webhook-delivery')) as { $defs: { event: { enum: string[] } }; properties: { attempts: { maximum: number } } };
    expect([...schema.$defs.event.enum].sort()).toEqual([...WEBHOOK_EVENTS].sort());
    expect(schema.properties.attempts.maximum).toBe(MAX_ATTEMPTS);
  });

  it('los campos de payload.data son exactamente los de toApiDocument, y su resultado cumple el esquema', () => {
    const row = {
      id: crypto.randomUUID(), externalId: null, status: 'COMPLETED', filename: 'c.pdf', templateId: null,
      createdAt: new Date('2026-11-28T08:00:00.000Z'), signedAt: new Date('2026-11-28T08:05:00.000Z'), consentDecision: null,
      revokedAt: null, revokedByDocumentId: null, revokesDocumentId: null, verificationCode: 'ABCD-EFGH', signedPdfSha256: 'ab'.repeat(32),
    };
    const wire = JSON.parse(JSON.stringify(toApiDocument(row))) as Record<string, unknown>;
    const schema = readJson(schemaPath('webhook-delivery')) as { $defs: { payload: { properties: { data: { required: string[]; properties: object } } } } };
    const data = schema.$defs.payload.properties.data;
    expect(Object.keys(wire).sort()).toEqual([...data.required].sort());
    expect(Object.keys(data.properties).sort()).toEqual([...data.required].sort());
    const validate = validatorOf(schemaPath('webhook-delivery'), 'payload');
    const body = { id: crypto.randomUUID(), event: 'document.completed', createdAt: new Date().toISOString(), data: wire };
    expect({ ok: validate(body), errors: validate.errors }).toEqual({ ok: true, errors: null });
  });

  it('el documento del cuerpo de los ejemplos cumple components.schemas.Document del OpenAPI', () => {
    const openapi = buildOpenApiSpec('https://clinicsign.example.org') as unknown as { components: { schemas: { Document: object } } };
    const doc = newAjv().compile(openapi.components.schemas.Document);
    const ex = readJson(path.join(EXAMPLES, 'webhook-delivery.examples.json')) as unknown as ExampleFile;
    const payloads = ex.valid.filter(c => c.def === 'payload').map(c => c.valor as { data: unknown });
    expect(payloads.length).toBeGreaterThanOrEqual(1);
    for (const p of payloads) expect({ ok: doc(p.data), errors: doc.errors }).toEqual({ ok: true, errors: null });
  });
});
