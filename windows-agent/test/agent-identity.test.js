// T-05.1/T-05.4: identidad del agente (clave en el propio PC, DPAPI, ACL, registro). node:test: `npm test`
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { X509Certificate } = require('crypto');
const { enroll, loadIdentity, dpapiProtector, restrictDirectory, dataDir, daysUntilExpiry, KEY_FILE } = require('../agent-identity');

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-id-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
// DPAPI simulada: el "cifrado" invierte los bytes (basta para comprobar que en disco NO está la clave en claro)
const fakeProtector = { protect: (b) => Buffer.from(b).reverse(), unprotect: (b) => Buffer.from(b).reverse() };
const noAcl = () => {};

test('el registro guarda la clave CIFRADA, el certificado y los metadatos; la clave en disco no es el PKCS#8 en claro', async (t) => {
  const dir = tmp(t);
  let sent;
  const post = async (url, body) => {
    sent = { url, body };
    return { status: 201, data: { agentId: 'a-1', tenantId: 't-1', certificate: '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n', caCertificate: 'CA', notAfter: '2027-11-29T00:00:00.000Z' } };
  };
  const out = await enroll({ apiBaseUrl: 'https://srv.local/', code: 'ABCD-EFGH-JKMN-PQRS', hostname: 'PC-1', version: '1.0.0', dir, protector: fakeProtector, post, restrict: noAcl });
  assert.equal(out.agentId, 'a-1');
  assert.equal(sent.url, 'https://srv.local/api/v1/agents/enroll');
  assert.equal(sent.body.code, 'ABCD-EFGH-JKMN-PQRS');
  assert.match(sent.body.csr, /BEGIN CERTIFICATE REQUEST/);
  assert.ok(!JSON.stringify(sent.body).includes('PRIVATE KEY'), 'la clave privada no viaja al servidor');

  const stored = fs.readFileSync(path.join(dir, KEY_FILE));
  assert.ok(!stored.includes(Buffer.from('PRIVATE KEY')));
  const id = loadIdentity({ dir, protector: fakeProtector });
  assert.equal(id.meta.agentId, 'a-1');
  // la clave recuperada es una clave EC P-256 válida
  const key = crypto.createPrivateKey(id.key);
  assert.equal(key.asymmetricKeyType, 'ec');
  assert.equal(key.asymmetricKeyDetails.namedCurve, 'prime256v1');
});

test('la CSR enviada corresponde a la clave guardada (la pública del certificado pedido es la del agente)', async (t) => {
  const dir = tmp(t);
  let csrPem;
  const post = async (_u, body) => { csrPem = body.csr; return { status: 201, data: { agentId: 'a', tenantId: 't', certificate: 'C', caCertificate: 'CA', notAfter: '2027-01-01T00:00:00Z' } }; };
  await enroll({ apiBaseUrl: 'https://s', code: 'X', hostname: 'h', version: '1.0.0', dir, protector: fakeProtector, post, restrict: noAcl });
  const x509 = require('@peculiar/x509');
  const csr = new x509.Pkcs10CertificateRequest(csrPem);
  assert.equal(await csr.verify(), true);
  const stored = crypto.createPrivateKey(loadIdentity({ dir, protector: fakeProtector }).key);
  const csrPublic = crypto.createPublicKey({ key: Buffer.from(csr.publicKey.rawData), format: 'der', type: 'spki' });
  assert.deepEqual(crypto.createPublicKey(stored).export({ type: 'spki', format: 'der' }), csrPublic.export({ type: 'spki', format: 'der' }));
});

test('si el servidor rechaza el código no se guarda nada (ni clave ni certificado)', async (t) => {
  const dir = tmp(t);
  const post = async () => ({ status: 401, data: { error: 'Código no válido' } });
  await assert.rejects(enroll({ apiBaseUrl: 'https://s', code: 'X', hostname: 'h', version: '1', dir, protector: fakeProtector, post, restrict: noAcl }), /401/);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(loadIdentity({ dir, protector: fakeProtector }), null);
});

test('el registro restringe el directorio antes de generar la clave', async (t) => {
  const dir = tmp(t);
  const calls = [];
  const post = async () => { assert.equal(calls.length, 1, 'ACL aplicada antes de pedir el certificado'); return { status: 500, data: {} }; };
  await assert.rejects(enroll({ apiBaseUrl: 'https://s', code: 'X', hostname: 'h', version: '1', dir, protector: fakeProtector, post, restrict: (d) => calls.push(d) }));
});

test('dpapiProtector pasa los datos por stdin en base64 y usa LocalMachine', () => {
  const seen = [];
  const run = (cmd, args, opts) => { seen.push({ cmd, args, input: opts.input }); return Buffer.from('cifrado').toString('base64'); };
  const p = dpapiProtector(run);
  const out = p.protect(Buffer.from('secreto'));
  assert.equal(out.toString(), 'cifrado');
  assert.equal(seen[0].cmd, 'powershell.exe');
  assert.equal(seen[0].input, Buffer.from('secreto').toString('base64'));
  assert.ok(seen[0].args.join(' ').includes("'LocalMachine'"));
  assert.ok(seen[0].args.join(' ').includes('::Protect('));
  assert.ok(!seen[0].args.join(' ').includes(Buffer.from('secreto').toString('base64')), 'los datos no van en la línea de comandos');
  p.unprotect(Buffer.from('x'));
  assert.ok(seen[1].args.join(' ').includes('::Unprotect('));
});

test('restrictDirectory quita la herencia y concede solo a SYSTEM y a la cuenta del servicio', () => {
  const calls = [];
  restrictDirectory('C:\\ProgramData\\ClinicalPrintSign', undefined, (cmd, args) => calls.push([cmd, ...args]));
  assert.deepEqual(calls.slice(0, 2).map(c => c[3]), ['NT AUTHORITY\\SYSTEM:(OI)(CI)F', 'NT SERVICE\\ClinicSignAgent:(OI)(CI)F']);
  assert.deepEqual(calls[2], ['icacls.exe', 'C:\\ProgramData\\ClinicalPrintSign', '/inheritance:r']); // la herencia se quita al final
});

test('dataDir usa AGENT_DATA_DIR o ProgramData en Windows; daysUntilExpiry cuenta días', () => {
  assert.equal(dataDir({ AGENT_DATA_DIR: 'X:\\d' }, 'win32'), 'X:\\d');
  assert.equal(dataDir({ ProgramData: 'C:\\PD' }, 'win32'), path.join('C:\\PD', 'ClinicalPrintSign'));
  assert.equal(daysUntilExpiry({ notAfter: '2027-01-11T00:00:00Z' }, new Date('2027-01-01T00:00:00Z').getTime()), 10);
});