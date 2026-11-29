// T-05.5b: actualizador del agente (node:test): `npm test`
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Readable } = require('stream');
const { isBlocked, decide, downloadVerified, swapExecutable, checkOnce, cleanupOldExecutable } = require('../updater');
const { buildSignedManifest } = require('../tools/sign-manifest');

const logger = { info() {}, warn() {} };
function setup(t, { version = '1.1.0', critical = false, body = crypto.randomBytes(3000) } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'updater-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const exe = path.join(dir, 'windows-agent.exe');
  fs.writeFileSync(exe, 'VERSION-VIEJA');
  const newBuild = path.join(dir, 'release.exe');
  fs.writeFileSync(newBuild, body);
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const signed = buildSignedManifest({ exe: newBuild, version, url: '/downloads/windows-agent.exe', critical, privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
  return { dir, exe, body, signed, publicPem: publicKey.export({ type: 'spki', format: 'pem' }) };
}
const stream = (buf) => Readable.from([buf]);
const at = (h, m = 0) => new Date(2026, 11, 2, h, m); // miércoles, hora local

test('isBlocked: franja diaria, límites y franja que cruza medianoche; vacía o inválida no bloquea', () => {
  assert.equal(isBlocked(at(10), '07:00-20:00'), true);
  assert.equal(isBlocked(at(7), '07:00-20:00'), true);
  assert.equal(isBlocked(at(20), '07:00-20:00'), false);
  assert.equal(isBlocked(at(23), '22:00-06:00'), true);
  assert.equal(isBlocked(at(3), '22:00-06:00'), true);
  assert.equal(isBlocked(at(12), '22:00-06:00'), false);
  for (const bad of ['', undefined, 'abc', '25:00-26:00', '08:00-08:00']) assert.equal(isBlocked(at(10), bad), false);
});

test('decide: al día, aplazada en horario bloqueado, crítica inmediata y nunca baja de versión', () => {
  const m = { version: '1.1.0', critical: false };
  assert.equal(decide(m, '1.1.0', at(22), '07:00-20:00'), 'none');
  assert.equal(decide(m, '1.2.0', at(22), '07:00-20:00'), 'none'); // downgrade
  assert.equal(decide(m, '1.0.0', at(10), '07:00-20:00'), 'defer');
  assert.equal(decide(m, '1.0.0', at(22), '07:00-20:00'), 'apply');
  assert.equal(decide({ ...m, critical: true }, '1.0.0', at(10), '07:00-20:00'), 'apply');
});

test('checkOnce aplica una actualización válida fuera del horario: descarga, verifica y sustituye el ejecutable', async (t) => {
  const s = setup(t);
  const r = await checkOnce({ fetchManifest: async () => s.signed, get: async () => stream(s.body), publicKeyPem: s.publicPem, currentVersion: '1.0.0', exePath: s.exe, now: at(22), logger });
  assert.equal(r, 'applied');
  assert.deepEqual(fs.readFileSync(s.exe), s.body);
  assert.equal(fs.readFileSync(`${s.exe}.old`, 'utf8'), 'VERSION-VIEJA');
  assert.equal(fs.existsSync(`${s.exe}.new`), false);
  cleanupOldExecutable(s.exe);
  assert.equal(fs.existsSync(`${s.exe}.old`), false);
});

test('en horario bloqueado la actualización normal se aplaza sin descargar; la crítica se aplica', async (t) => {
  const s = setup(t);
  let downloads = 0;
  const get = async () => { downloads++; return stream(s.body); };
  assert.equal(await checkOnce({ fetchManifest: async () => s.signed, get, publicKeyPem: s.publicPem, currentVersion: '1.0.0', exePath: s.exe, now: at(10), logger }), 'defer');
  assert.equal(downloads, 0);
  const c = setup(t, { critical: true });
  assert.equal(await checkOnce({ fetchManifest: async () => c.signed, get: async () => stream(c.body), publicKeyPem: c.publicPem, currentVersion: '1.0.0', exePath: c.exe, now: at(10), logger }), 'applied');
});

test('un manifiesto con firma inválida no descarga ni cambia nada', async (t) => {
  const s = setup(t);
  const other = crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
  let downloads = 0;
  await assert.rejects(checkOnce({ fetchManifest: async () => s.signed, get: async () => { downloads++; return stream(s.body); }, publicKeyPem: other, currentVersion: '1.0.0', exePath: s.exe, now: at(22), logger }), /firma/);
  assert.equal(downloads, 0);
  assert.equal(fs.readFileSync(s.exe, 'utf8'), 'VERSION-VIEJA');
});

test('una descarga alterada (hash distinto), más corta o más larga se descarta y deja el ejecutable intacto', async (t) => {
  const s = setup(t);
  for (const bad of [crypto.randomBytes(3000), s.body.subarray(0, 2999), Buffer.concat([s.body, Buffer.from('x')])]) {
    await assert.rejects(checkOnce({ fetchManifest: async () => s.signed, get: async () => stream(bad), publicKeyPem: s.publicPem, currentVersion: '1.0.0', exePath: s.exe, now: at(22), logger }));
    assert.equal(fs.readFileSync(s.exe, 'utf8'), 'VERSION-VIEJA');
    assert.equal(fs.existsSync(`${s.exe}.new`), false);
  }
});

test('swapExecutable restaura el original si no puede colocar el nuevo', (t) => {
  const s = setup(t);
  assert.throws(() => swapExecutable(s.exe, path.join(s.dir, 'no-existe.new')));
  assert.equal(fs.readFileSync(s.exe, 'utf8'), 'VERSION-VIEJA');
  assert.equal(fs.existsSync(`${s.exe}.old`), false);
});

test('downloadVerified rechaza un flujo que supera el tamaño sin escribir el archivo', async (t) => {
  const s = setup(t);
  const dest = path.join(s.dir, 'x.new');
  await assert.rejects(downloadVerified({ url: '/x', dest, size: 10, sha256: 'a'.repeat(64), get: async () => stream(Buffer.alloc(100)) }), /supera/);
  assert.equal(fs.existsSync(dest), false);
});