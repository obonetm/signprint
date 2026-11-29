// Lógica del agente sin efectos (se prueba con `npm test`): qué hacer ante cada error, nombres de destino y TLS.
const fs = require('fs');
const https = require('https');
const path = require('path');

/** Respuestas que indican que el archivo es inválido: reintentar nunca lo arreglará. */
const REJECTED_STATUSES = new Set([400, 413, 415, 422]);
/** Credenciales del agente (no del archivo) o límite de peticiones: se reintenta sin límite de intentos. */
const WAIT_STATUSES = new Set([401, 403, 408, 429]);

/**
 * Qué hacer tras un error de subida:
 *  - 'reject': el servidor rechaza el archivo → carpeta de errores;
 *  - 'wait': credenciales o demasiadas peticiones → reintentar más tarde sin contarlo como fallo (AUDITORIA INT-9:
 *    antes un 429 contaba y, tras 10, el documento acababa en errores aunque fuera válido);
 *  - 'duplicate': ya entregado (409) → a procesados;
 *  - 'retry': error transitorio (red, 5xx) → reintentar, y tras `maxAttempts` a errores.
 */
function classifyUploadError(status) {
  if (status === undefined || status === null) return 'retry';
  // 409: el servidor ya tiene este PDF de este agente (T-05.3b): cuenta como entregado, no como error
  if (status === 409) return 'duplicate';
  if (REJECTED_STATUSES.has(status)) return 'reject';
  if (WAIT_STATUSES.has(status)) return 'wait';
  return 'retry';
}

/** Milisegundos de la cabecera Retry-After (segundos o fecha HTTP), acotados a [1 s, 15 min]; null si no hay. */
function retryAfterMs(header, now = Date.now()) {
  if (header === undefined || header === null || header === '') return null;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(String(header)) - now;
  if (!Number.isFinite(ms)) return null;
  return Math.min(Math.max(ms, 1000), 15 * 60 * 1000);
}

/** Ruta libre en `dir` para `filename`: si ya existe uno con ese nombre se añade la marca de tiempo (no se pisa). */
function uniqueDestination(dir, filename, exists = fs.existsSync, now = Date.now()) {
  const dest = path.join(dir, filename);
  if (!exists(dest)) return dest;
  const { name, ext } = path.parse(filename);
  return path.join(dir, `${name}_${now}${ext}`);
}

/**
 * Agente HTTPS que confía en la CA del hospital (AGENT_CA_FILE, PEM) además de las públicas (AUDITORIA INT-8:
 * sin ella, el agente rechaza el certificado autofirmado o de la CA interna y no sube nada). Null si no se configura.
 */
function httpsAgentFor(caFile, readFile = fs.readFileSync) {
  if (!caFile) return null;
  const ca = readFile(caFile, 'utf8');
  if (!/-----BEGIN CERTIFICATE-----/.test(ca)) throw new Error(`AGENT_CA_FILE (${caFile}) no contiene un certificado PEM.`);
  return new https.Agent({ ca: [ca, ...require('tls').rootCertificates] });
}

/** URL de subida: API_UPLOAD_URL o, si no se define, la de API_BASE_URL (antes iba a 127.0.0.1 aunque hubiera base). */
function uploadUrl(env) {
  if (env.API_UPLOAD_URL) return env.API_UPLOAD_URL;
  return `${(env.API_BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '')}/api/documents/upload`;
}

/** URL de subida con certificado de cliente (T-05.2): siempre /api/v1/agents/upload sobre API_BASE_URL (no API_UPLOAD_URL, que el instalador anterior fijaba a la ruta de la clave). */
function agentUploadUrl(env) {
  return `${(env.API_BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '')}/api/v1/agents/upload`;
}

/**
 * Id del departamento (TENANT_ID del .env que escribe el instalador). Sin él el backend rechaza cada subida, así que
 * el agente no arranca. Mismo formato que admite install.bat: un UUID (hexadecimal y guiones).
 */
function requiredTenantId(env) {
  const id = String(env.TENANT_ID ?? '').trim();
  if (!id) throw new Error('falta TENANT_ID (id del departamento que muestra IT al descargar el instalador).');
  if (!/^[0-9a-fA-F-]+$/.test(id)) throw new Error('TENANT_ID no tiene el formato de un id de departamento (UUID).');
  return id;
}

/** Tamaño máximo de un PDF (igual que el backend: PDF_UPLOAD_MAX_BYTES). MAX_PDF_BYTES del .env lo reduce o amplía. */
const DEFAULT_MAX_PDF_BYTES = 20 * 1024 * 1024;
function maxPdfBytes(env) {
  const n = Number(env.MAX_PDF_BYTES);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_MAX_PDF_BYTES;
}

/**
 * Abre el archivo y lo valida SIN cargarlo en memoria: apertura de lectura/escritura (si el spooler aún lo tiene bloqueado
 * falla con EBUSY/EPERM y el llamante lo reintenta), tamaño entre 1 byte y `maxBytes`, cabecera `%PDF-` y SHA-256.
 * El descriptor se mantiene abierto durante el cálculo. Devuelve { ok: true, size, sha256 } o { ok: false, reason }.
 */
async function inspectPdfFile(filePath, maxBytes, fsImpl = fs) {
  const fd = fsImpl.openSync(filePath, 'r+');
  try {
    const { size } = fsImpl.fstatSync(fd);
    if (size === 0) return { ok: false, reason: 'archivo vacío (0 bytes)' };
    if (size > maxBytes) return { ok: false, reason: `supera el tamaño máximo (${size} > ${maxBytes} bytes)` };
    const head = Buffer.alloc(5);
    fsImpl.readSync(fd, head, 0, 5, 0);
    if (head.toString('latin1') !== '%PDF-') return { ok: false, reason: 'no empieza por %PDF- (no es un PDF)' };
    const hash = require('crypto').createHash('sha256');
    const chunk = Buffer.alloc(64 * 1024);
    for (let pos = 0; pos < size;) {
      const read = fsImpl.readSync(fd, chunk, 0, Math.min(chunk.length, size - pos), pos);
      if (read === 0) break;
      hash.update(chunk.subarray(0, read));
      pos += read;
    }
    return { ok: true, size, sha256: hash.digest('hex') };
  } finally {
    fsImpl.closeSync(fd);
  }
}

/** Idempotency-Key estable por contenido: reintentar el mismo PDF envía siempre la misma clave. */
function idempotencyKey(sha256) {
  return `sha256-${sha256}`;
}

/**
 * Cola local persistente (JSON junto al spooler): intentos fallidos y «no reintentar antes de» de cada archivo,
 * para que un reinicio del servicio no pierda el estado. Escritura atómica (archivo temporal + renombrado).
 */
class PersistentQueue {
  constructor(file, fsImpl = fs) {
    this.file = file;
    this.fs = fsImpl;
    try { this.entries = JSON.parse(this.fs.readFileSync(file, 'utf8')); } catch { this.entries = {}; }
    if (typeof this.entries !== 'object' || this.entries === null || Array.isArray(this.entries)) this.entries = {};
  }
  get(key) { return this.entries[key] || { attempts: 0, notBefore: 0 }; }
  set(key, patch) {
    this.entries[key] = { ...this.get(key), ...patch };
    this.save();
  }
  delete(key) {
    if (key in this.entries) { delete this.entries[key]; this.save(); }
  }
  save() {
    const tmp = `${this.file}.tmp`;
    this.fs.writeFileSync(tmp, JSON.stringify(this.entries));
    this.fs.renameSync(tmp, this.file);
  }
}

module.exports = {
  agentUploadUrl, classifyUploadError, retryAfterMs, uniqueDestination, httpsAgentFor, uploadUrl, requiredTenantId, REJECTED_STATUSES,
  maxPdfBytes, inspectPdfFile, idempotencyKey, PersistentQueue, DEFAULT_MAX_PDF_BYTES,
};
