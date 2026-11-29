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
 *  - 'retry': error transitorio (red, 5xx) → reintentar, y tras `maxAttempts` a errores.
 */
function classifyUploadError(status) {
  if (status === undefined || status === null) return 'retry';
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

module.exports = { classifyUploadError, retryAfterMs, uniqueDestination, httpsAgentFor, uploadUrl, requiredTenantId, REJECTED_STATUSES };
