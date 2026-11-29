// Actualizador del agente (PD-05, T-05.5b). Cada 6 h pide el manifiesto firmado (mTLS), verifica la firma Ed25519 con la
// clave pública incrustada, descarga el ejecutable, comprueba tamaño y SHA-256 y lo sustituye. Una actualización normal
// solo se aplica fuera del horario bloqueado (UPDATE_BLOCKED_HOURS, 07:00-20:00 por defecto); una marcada `critical` en el
// manifiesto se aplica de inmediato. Nunca baja de versión (el manifiesto debe ser estrictamente más nuevo).
const crypto = require('crypto');
const fs = require('fs');
const { verifyManifest, compareVersions } = require('./manifest-verify');

const DEFAULT_BLOCKED_HOURS = '07:00-20:00';
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** Código de salida con el que el proceso pide a WinSW que lo reinicie (acción onfailure=restart) con el ejecutable nuevo. */
const RESTART_EXIT_CODE = 75;

/** Minutos desde medianoche de "HH:MM"; null si el formato no es válido. */
function minutesOf(hhmm) {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** ¿Cae `now` (hora local) en la franja "HH:MM-HH:MM" (admite la que cruza medianoche)? Vacía o inválida = nunca bloquea. */
function isBlocked(now, blockedHours) {
  const m = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(String(blockedHours || '').trim());
  if (!m) return false;
  const [from, to] = [minutesOf(m[1]), minutesOf(m[2])];
  if (from === null || to === null || from === to) return false;
  const cur = now.getHours() * 60 + now.getMinutes();
  return from < to ? cur >= from && cur < to : cur >= from || cur < to;
}

/** Decide qué hacer con un manifiesto ya verificado: 'none' (al día), 'defer' (hay que esperar a la ventana) o 'apply'. */
function decide(manifest, currentVersion, now, blockedHours) {
  if (compareVersions(manifest.version, currentVersion) <= 0) return 'none';
  if (!manifest.critical && isBlocked(now, blockedHours)) return 'defer';
  return 'apply';
}

/**
 * Descarga a `dest` con límite de tamaño y comprueba SHA-256 y tamaño del manifiesto. `get(url)` devuelve un flujo legible
 * (por defecto axios con el agente HTTPS). Si algo no coincide, borra lo descargado y lanza.
 */
async function downloadVerified({ url, dest, size, sha256, get, fsImpl = fs }) {
  const stream = await get(url);
  const hash = crypto.createHash('sha256');
  let total = 0;
  const out = fsImpl.createWriteStream(dest, { mode: 0o700 });
  try {
    await new Promise((resolve, reject) => {
      stream.on('data', (chunk) => {
        total += chunk.length;
        if (total > size) { reject(new Error('la descarga supera el tamaño del manifiesto')); stream.destroy(); return; }
        hash.update(chunk);
        out.write(chunk);
      });
      stream.on('error', reject);
      // En Windows no se puede renombrar ni borrar un archivo con el descriptor abierto: se espera a 'close'
      out.once('close', resolve);
      out.on('error', reject);
      stream.on('end', () => out.end());
    });
    if (total !== size) throw new Error(`tamaño descargado (${total}) distinto del manifiesto (${size})`);
    if (hash.digest('hex') !== sha256) throw new Error('el SHA-256 de la descarga no coincide con el manifiesto');
  } catch (error) {
    if (!out.closed) await new Promise((resolve) => { out.once('close', resolve); out.destroy(); });
    try { fsImpl.unlinkSync(dest); } catch { /* no existía */ }
    throw error;
  }
}

/**
 * Sustituye el ejecutable en marcha: Windows no deja borrar un .exe en uso, pero sí renombrarlo. Se conserva el anterior
 * como `.old` (se borra en el siguiente arranque) para poder volver atrás a mano.
 */
function swapExecutable(exePath, newPath, fsImpl = fs) {
  const oldPath = `${exePath}.old`;
  try { fsImpl.unlinkSync(oldPath); } catch { /* no había */ }
  fsImpl.renameSync(exePath, oldPath);
  try {
    fsImpl.renameSync(newPath, exePath);
  } catch (error) {
    fsImpl.renameSync(oldPath, exePath); // no deja el servicio sin ejecutable
    throw error;
  }
}

/** Borra el `.old` de una actualización anterior (se llama al arrancar). */
function cleanupOldExecutable(exePath, fsImpl = fs) {
  try { fsImpl.unlinkSync(`${exePath}.old`); } catch { /* nada que limpiar */ }
}

/**
 * Una comprobación completa. Devuelve 'none' | 'defer' | 'applied' (el llamante sale con RESTART_EXIT_CODE).
 * Dependencias inyectables: `fetchManifest()` → { payload, signature }; `get(url)` → flujo; `exePath`; `logger`.
 */
async function checkOnce({ fetchManifest, get, publicKeyPem, currentVersion, exePath, now = new Date(), blockedHours = DEFAULT_BLOCKED_HOURS, logger, fsImpl = fs }) {
  const manifest = verifyManifest(await fetchManifest(), publicKeyPem);
  const action = decide(manifest, currentVersion, now, blockedHours);
  if (action === 'none') return 'none';
  if (action === 'defer') {
    logger.info(`[update] Hay una versión nueva (${manifest.version}); se aplicará fuera de ${blockedHours}.`);
    return 'defer';
  }
  const staged = `${exePath}.new`;
  logger.info(`[update] Descargando la versión ${manifest.version}${manifest.critical ? ' (crítica)' : ''}...`);
  await downloadVerified({ url: manifest.url, dest: staged, size: manifest.size, sha256: manifest.sha256, get, fsImpl });
  swapExecutable(exePath, staged, fsImpl);
  logger.info(`[update] Versión ${manifest.version} instalada; se reinicia el servicio.`);
  return 'applied';
}

module.exports = {
  isBlocked, decide, downloadVerified, swapExecutable, cleanupOldExecutable, checkOnce,
  DEFAULT_BLOCKED_HOURS, CHECK_INTERVAL_MS, RESTART_EXIT_CODE,
};
