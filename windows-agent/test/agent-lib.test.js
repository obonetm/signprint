// Tests del agente (node:test, sin dependencias): `npm test`
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { classifyUploadError, retryAfterMs, uniqueDestination, httpsAgentFor, uploadUrl, requiredTenantId } = require('../agent-lib');

test('INT-9: un 429 o un 408 no llevan el documento a errores (se espera y se reintenta sin límite)', () => {
  assert.equal(classifyUploadError(429), 'wait');
  assert.equal(classifyUploadError(408), 'wait');
  assert.equal(classifyUploadError(401), 'wait');
  assert.equal(classifyUploadError(403), 'wait');
});

test('archivos inválidos van a errores; red y 5xx se reintentan', () => {
  for (const s of [400, 413, 415, 422]) assert.equal(classifyUploadError(s), 'reject');
  for (const s of [undefined, 500, 502, 503, 504]) assert.equal(classifyUploadError(s), 'retry');
});

test('Retry-After en segundos o como fecha, acotado entre 1 s y 15 min', () => {
  assert.equal(retryAfterMs('30'), 30000);
  assert.equal(retryAfterMs('0'), 1000);
  assert.equal(retryAfterMs('99999'), 15 * 60 * 1000);
  const now = Date.parse('2026-11-27T10:00:00Z');
  assert.equal(retryAfterMs('Fri, 27 Nov 2026 10:01:00 GMT', now), 60000);
  assert.equal(retryAfterMs(undefined), null);
  assert.equal(retryAfterMs('mañana'), null);
});

test('no se pisa un archivo con el mismo nombre en procesados o errores', () => {
  const dir = path.join('C:', 'spool', 'procesados');
  assert.equal(uniqueDestination(dir, 'consentimiento.pdf', () => false), path.join(dir, 'consentimiento.pdf'));
  assert.equal(uniqueDestination(dir, 'consentimiento.pdf', () => true, 123), path.join(dir, 'consentimiento_123.pdf'));
});

test('INT-8: AGENT_CA_FILE debe ser un certificado PEM; sin él no se cambia nada', () => {
  assert.equal(httpsAgentFor(undefined), null);
  const pem = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';
  assert.ok(httpsAgentFor('ca.pem', () => pem));
  assert.throws(() => httpsAgentFor('ca.pem', () => 'no es un certificado'), /PEM/);
});

test('la URL de subida sale de API_BASE_URL si no se indica otra', () => {
  assert.equal(uploadUrl({ API_BASE_URL: 'https://firma.hospital.local/' }), 'https://firma.hospital.local/api/documents/upload');
  assert.equal(uploadUrl({ API_UPLOAD_URL: 'https://x/u', API_BASE_URL: 'https://y' }), 'https://x/u');
  assert.equal(uploadUrl({}), 'http://127.0.0.1:3000/api/documents/upload');
});

test('PD-02: sin TENANT_ID el agente no arranca (ya no hay modo standalone que lo resuelva)', () => {
  assert.throws(() => requiredTenantId({}), /falta TENANT_ID/);
  assert.throws(() => requiredTenantId({ TENANT_ID: '   ' }), /falta TENANT_ID/);
  assert.throws(() => requiredTenantId({ TENANT_ID: 'default', STANDALONE_MODE: 'true' }), /formato/);
  assert.equal(requiredTenantId({ TENANT_ID: ' 3f2b1c9e-0a4d-4e8f-9b1a-2c3d4e5f6a7b ' }), '3f2b1c9e-0a4d-4e8f-9b1a-2c3d4e5f6a7b');
});
