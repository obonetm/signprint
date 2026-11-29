// Manifiesto de actualización firmado (PD-05, T-05.5): verificación en el agente. Sin dependencias (node:crypto).
// Formato: { payload: "<JSON como texto>", signature: "<base64>" }; la firma es Ed25519 sobre los bytes UTF-8 de `payload`.
const crypto = require('crypto');

/** Compara versiones X.Y.Z: <0 si a < b, 0 si iguales, >0 si a > b. Lanza si no tienen ese formato. */
function compareVersions(a, b) {
  const parse = (v) => {
    const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v));
    if (!m) throw new Error(`versión no válida: ${v}`);
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  };
  const [pa, pb] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

/**
 * Verifica la firma con la clave pública (PEM) y devuelve el contenido del manifiesto. Lanza ante cualquier fallo:
 * forma incorrecta, firma inválida o campos fuera de formato. La URL debe ser una ruta relativa del propio servidor.
 */
function verifyManifest(signed, publicKeyPem) {
  if (!signed || typeof signed.payload !== 'string' || typeof signed.signature !== 'string') throw new Error('manifiesto mal formado');
  const publicKey = crypto.createPublicKey(publicKeyPem);
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('la clave pública del actualizador debe ser Ed25519');
  const ok = crypto.verify(null, Buffer.from(signed.payload, 'utf8'), publicKey, Buffer.from(signed.signature, 'base64'));
  if (!ok) throw new Error('firma del manifiesto no válida');

  const m = JSON.parse(signed.payload);
  if (typeof m.version !== 'string') throw new Error('manifiesto sin versión');
  compareVersions(m.version, '0.0.0');
  if (typeof m.url !== 'string' || !/^\/[A-Za-z0-9._\-/]+$/.test(m.url) || m.url.includes('..')) throw new Error('URL del manifiesto no permitida');
  if (typeof m.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(m.sha256)) throw new Error('sha256 del manifiesto no válido');
  if (!Number.isInteger(m.size) || m.size <= 0) throw new Error('tamaño del manifiesto no válido');
  return { version: m.version, url: m.url, sha256: m.sha256, size: m.size, critical: m.critical === true };
}

module.exports = { verifyManifest, compareVersions };