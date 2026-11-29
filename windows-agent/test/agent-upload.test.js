// T-05.3a: validación del PDF, SHA-256, idempotencia y cola persistente (node:test): `npm test`
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {
  classifyUploadError, maxPdfBytes, inspectPdfFile, idempotencyKey, PersistentQueue, DEFAULT_MAX_PDF_BYTES,
} = require('../agent-lib');

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('un 409 (duplicado) se trata como entregado', () => {
  assert.equal(classifyUploadError(409), 'duplicate');
});

test('tamaño máximo por defecto 20 MB y configurable', () => {
  assert.equal(maxPdfBytes({}), DEFAULT_MAX_PDF_BYTES);
  assert.equal(maxPdfBytes({ MAX_PDF_BYTES: '1000' }), 1000);
  assert.equal(maxPdfBytes({ MAX_PDF_BYTES: 'abc' }), DEFAULT_MAX_PDF_BYTES);
});

test('inspectPdfFile acepta un PDF y calcula su SHA-256', async (t) => {
  const file = path.join(tmpDir(t), 'a.pdf');
  const body = Buffer.concat([Buffer.from('%PDF-1.7\n'), crypto.randomBytes(200000)]);
  fs.writeFileSync(file, body);
  const r = await inspectPdfFile(file, 1024 * 1024);
  assert.equal(r.ok, true);
  assert.equal(r.size, body.length);
  assert.equal(r.sha256, crypto.createHash('sha256').update(body).digest('hex'));
});

test('inspectPdfFile rechaza vacío, sin cabecera %PDF y demasiado grande', async (t) => {
  const dir = tmpDir(t);
  const empty = path.join(dir, 'e.pdf'); fs.writeFileSync(empty, '');
  const fake = path.join(dir, 'f.pdf'); fs.writeFileSync(fake, 'MZ this is not a pdf');
  const big = path.join(dir, 'b.pdf'); fs.writeFileSync(big, Buffer.concat([Buffer.from('%PDF-1.4'), Buffer.alloc(100)]));
  assert.equal((await inspectPdfFile(empty, 1000)).ok, false);
  assert.match((await inspectPdfFile(fake, 1000)).reason, /%PDF-/);
  assert.match((await inspectPdfFile(big, 50)).reason, /tamaño máximo/);
});

test('la Idempotency-Key es estable para el mismo contenido', () => {
  assert.equal(idempotencyKey('ab'.repeat(32)), idempotencyKey('ab'.repeat(32)));
  assert.notEqual(idempotencyKey('ab'.repeat(32)), idempotencyKey('cd'.repeat(32)));
});

test('la cola persistente sobrevive a un reinicio y tolera un archivo corrupto', (t) => {
  const file = path.join(tmpDir(t), '.cola.json');
  const q1 = new PersistentQueue(file);
  q1.set('k1', { attempts: 3, notBefore: 99 });
  assert.deepEqual(new PersistentQueue(file).get('k1'), { attempts: 3, notBefore: 99 });
  q1.delete('k1');
  assert.equal(new PersistentQueue(file).get('k1').attempts, 0);
  fs.writeFileSync(file, '{no es json');
  assert.deepEqual(new PersistentQueue(file).get('x'), { attempts: 0, notBefore: 0 });
});

// ── T-05.2: URL de subida con certificado ──
const { agentUploadUrl } = require('../agent-lib');
test('con certificado la subida va a /api/v1/agents/upload sobre API_BASE_URL e ignora API_UPLOAD_URL', () => {
  assert.equal(agentUploadUrl({ API_BASE_URL: 'https://srv.local/' }), 'https://srv.local/api/v1/agents/upload');
  assert.equal(agentUploadUrl({ API_BASE_URL: 'https://srv.local', API_UPLOAD_URL: 'https://srv.local/api/documents/upload' }), 'https://srv.local/api/v1/agents/upload');
});