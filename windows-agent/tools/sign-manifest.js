#!/usr/bin/env node
// Firma el manifiesto de actualización del agente (PD-05, T-05.5a). Se ejecuta en la PUBLICACIÓN, nunca en el servidor.
//
//   node tools/sign-manifest.js --exe bin/windows-agent.exe --version 1.2.0 --key release-ed25519.pem \
//        [--url /downloads/windows-agent.exe] [--critical] [--out bin/agent-manifest.json]
//
// La clave privada Ed25519 (PEM PKCS#8) NO se versiona ni se sube al servidor: vive en un secreto de la CI o en el
// equipo de quien publica (H-07). La pública va incrustada en el agente (update-key.pem). Generar un par:
//   node tools/sign-manifest.js --generate-key release-ed25519.pem update-key.pem
const crypto = require('crypto');
const fs = require('fs');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name) => process.argv.includes(`--${name}`);

/** Construye y firma el manifiesto (función pura salvo la lectura del ejecutable: la prueban los tests). */
function buildSignedManifest({ exe, version, url, critical, privateKeyPem, now = new Date() }) {
  const data = fs.readFileSync(exe);
  const payload = JSON.stringify({
    version,
    url,
    sha256: crypto.createHash('sha256').update(data).digest('hex'),
    size: data.length,
    ...(critical ? { critical: true } : {}),
    publishedAt: now.toISOString(),
  });
  const key = crypto.createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('la clave de firma debe ser Ed25519');
  return { payload, signature: crypto.sign(null, Buffer.from(payload, 'utf8'), key).toString('base64') };
}

function main() {
  if (flag('generate-key')) {
    const [priv, pub] = process.argv.slice(process.argv.indexOf('--generate-key') + 1);
    if (!priv || !pub) throw new Error('uso: --generate-key <privada.pem> <publica.pem>');
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    fs.writeFileSync(priv, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    fs.writeFileSync(pub, publicKey.export({ type: 'spki', format: 'pem' }));
    console.log(`Clave privada: ${priv} (no la versione ni la suba al servidor). Clave pública: ${pub}`);
    return;
  }
  const exe = arg('exe'); const version = arg('version'); const keyFile = arg('key');
  if (!exe || !version || !keyFile) throw new Error('uso: --exe <ejecutable> --version X.Y.Z --key <privada.pem> [--url /ruta] [--critical] [--out archivo]');
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('la versión debe ser X.Y.Z');
  const signed = buildSignedManifest({
    exe, version, url: arg('url') || '/downloads/windows-agent.exe', critical: flag('critical'),
    privateKeyPem: fs.readFileSync(keyFile, 'utf8'),
  });
  const out = arg('out') || 'agent-manifest.json';
  fs.writeFileSync(out, JSON.stringify(signed, null, 2));
  console.log(`Manifiesto firmado escrito en ${out} (versión ${version}).`);
}

if (require.main === module) {
  try { main(); } catch (e) { console.error(`❌ ${e.message}`); process.exit(1); }
}
module.exports = { buildSignedManifest };