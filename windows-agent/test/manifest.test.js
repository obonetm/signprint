// T-05.5a: firma y verificación del manifiesto de actualización (node:test): `npm test`
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { verifyManifest, compareVersions } = require('../manifest-verify');
const { buildSignedManifest } = require('../tools/sign-manifest');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const exe = path.join(dir, 'windows-agent.exe');
  fs.writeFileSync(exe, crypto.randomBytes(5000));
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  return {
    exe,
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }),
  };
}

test('un manifiesto firmado se verifica y trae sha256 y tamaño del ejecutable', (t) => {
  const s = setup(t);
  const signed = buildSignedManifest({ exe: s.exe, version: '1.2.0', url: '/downloads/windows-agent.exe', critical: true, privateKeyPem: s.privatePem });
  const m = verifyManifest(signed, s.publicPem);
  assert.equal(m.version, '1.2.0');
  assert.equal(m.critical, true);
  assert.equal(m.size, 5000);
  assert.equal(m.sha256, crypto.createHash('sha256').update(fs.readFileSync(s.exe)).digest('hex'));
});

test('una firma de otra clave, un payload alterado o una firma corrupta se rechazan', (t) => {
  const s = setup(t);
  const other = crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
  const signed = buildSignedManifest({ exe: s.exe, version: '1.2.0', url: '/downloads/windows-agent.exe', privateKeyPem: s.privatePem });
  assert.throws(() => verifyManifest(signed, other), /firma/);
  const tampered = { ...signed, payload: signed.payload.replace('1.2.0', '9.9.9') };
  assert.throws(() => verifyManifest(tampered, s.publicPem), /firma/);
  assert.throws(() => verifyManifest({ ...signed, signature: Buffer.alloc(64).toString('base64') }, s.publicPem), /firma/);
  assert.throws(() => verifyManifest({ payload: 1 }, s.publicPem), /mal formado/);
});

test('rechaza una clave pública que no es Ed25519 y una URL con ruta fuera del servidor', (t) => {
  const s = setup(t);
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' });
  const signed = buildSignedManifest({ exe: s.exe, version: '1.0.0', url: '/downloads/windows-agent.exe', privateKeyPem: s.privatePem });
  assert.throws(() => verifyManifest(signed, rsa), /Ed25519/);
  for (const url of ['https://evil.example/agent.exe', '/downloads/../etc/passwd', 'downloads/x.exe']) {
    const bad = buildSignedManifest({ exe: s.exe, version: '1.0.0', url, privateKeyPem: s.privatePem });
    assert.throws(() => verifyManifest(bad, s.publicPem), /URL/);
  }
});

test('la firma exige una clave privada Ed25519', (t) => {
  const s = setup(t);
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.throws(() => buildSignedManifest({ exe: s.exe, version: '1.0.0', url: '/x', privateKeyPem: rsa }), /Ed25519/);
});

test('compareVersions ordena X.Y.Z numéricamente (1.10.0 > 1.9.0) y rechaza otros formatos', () => {
  assert.ok(compareVersions('1.10.0', '1.9.0') > 0);
  assert.ok(compareVersions('1.2.3', '1.2.4') < 0);
  assert.equal(compareVersions('2.0.0', '2.0.0'), 0);
  assert.throws(() => compareVersions('1.2', '1.0.0'), /no válida/);
});