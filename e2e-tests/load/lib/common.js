// Utilidades compartidas de los escenarios k6 (T-00.9): autenticación, subida de PDF, flujo de firma y
// cliente de socket.io mínimo. Todo se hace por HTTP/WebSocket contra el stack real; nada se simula en el backend.
//
// Autenticación (igual que e2e-tests/helpers/session.ts):
//   departamento (slug + contraseña de demostración) → token de dispositivo y tabletId
//   IT (IT-ADMIN + PIN de demostración)              → clave del agente y alta del profesional de carga
//   profesional (alta por IT, cambio del PIN inicial) → token de sesión de la tablet
import http from 'k6/http';
import crypto from 'k6/crypto';
import encoding from 'k6/encoding';
import { WebSocket } from 'k6/websockets';
import { Counter, Trend } from 'k6/metrics';

export const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:3000';
const WS_URL = BASE_URL.replace(/^http/, 'ws');
const TENANT_SLUG = __ENV.E2E_TENANT_SLUG || 'departamento-it';
const TENANT_PASSWORD = __ENV.E2E_TENANT_PASSWORD || 'admin1234';
const IT_OPERATOR = __ENV.E2E_IT_OPERATOR || 'IT-ADMIN';
const IT_PIN = __ENV.E2E_IT_PIN || '1234';
const DATA_DIR = __ENV.DATA_DIR || '/datos';
const TABLET_POOL = Number(__ENV.LOAD_K6_TABLET_POOL || 20);

// Datos sintéticos generados por run.sh (tools/generar_datos.py): nunca PDF ni firmas reales
export const PDF = open(`${DATA_DIR}/carga.pdf`, 'b');
const SIGNATURE_DATA_URL = open(`${DATA_DIR}/firma.dataurl`);
export const PDF_SHA256 = crypto.sha256(PDF, 'hex');
const SIGNATURE_SHA256 = crypto.sha256(SIGNATURE_DATA_URL, 'hex');

export const JSON_HEADERS = { 'Content-Type': 'application/json' };

// ── Métricas propias comunes ───────────────────────────────────────────────
export const flowErrors = new Counter('flujo_errores');

/** IP de origen simulada: el backend corre con TRUST_PROXY=1 (como detrás de nginx) y limita la subida a 100
 *  por IP y 15 min; cada «PC de impresión» o tablet real tiene la suya. Solo vale con ese ajuste del stack. */
export function fakeIp(n) {
  return `10.${(Math.floor(n / 250) % 250) + 1}.${(n % 250) + 1}.1`;
}

function tenantHeaders(prov, ip, extra) {
  return Object.assign({ 'X-Tenant-Id': prov.tenantId, 'X-Forwarded-For': ip }, extra || {});
}

function mustOk(res, what) {
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`${what} falló (${res.status}): ${String(res.body).slice(0, 200)}`);
  }
  return res.json();
}

/**
 * Prepara el departamento de pruebas (se llama desde setup()): login de departamento (varias tablets), IT,
 * clave del agente y un profesional de carga con su sesión. Devuelve solo datos serializables.
 */
export function provision() {
  const ip = fakeIp(249);
  const tablets = [];
  for (let i = 0; i < TABLET_POOL; i++) {
    const t = mustOk(
      http.post(`${BASE_URL}/api/tenants/login`, JSON.stringify({ slug: TENANT_SLUG, password: TENANT_PASSWORD }),
        { headers: Object.assign({ 'X-Forwarded-For': ip }, JSON_HEADERS) }),
      'Login de departamento');
    tablets.push({ tenantId: t.id, deviceToken: t.deviceToken, tabletId: t.tabletId });
  }
  const tenantId = tablets[0].tenantId;
  const prov = { tenantId, tablets };

  const it = mustOk(
    http.post(`${BASE_URL}/api/users/login`, JSON.stringify({ operatorId: IT_OPERATOR, pin: IT_PIN }),
      { headers: tenantHeaders(prov, ip, Object.assign({ 'X-Device-Token': tablets[0].deviceToken }, JSON_HEADERS)) }),
    'Login de IT');
  prov.itToken = it.token;
  const itHeaders = tenantHeaders(prov, ip, Object.assign({ Authorization: `Bearer ${it.token}` }, JSON_HEADERS));

  // Profesional de carga: alta por IT con PIN inicial y cambio obligatorio del PIN (como en la tablet real)
  const operatorId = `LOAD-${Date.now().toString(36)}`;
  const initialPin = '2468';
  const pin = '1357';
  mustOk(http.post(`${BASE_URL}/api/users`, JSON.stringify({ operatorId, name: 'Profesional de carga', role: 'doctor', pin: initialPin }),
    { headers: itHeaders }), 'Alta del profesional de carga');
  const first = mustOk(
    http.post(`${BASE_URL}/api/users/login`, JSON.stringify({ operatorId, pin: initialPin }),
      { headers: tenantHeaders(prov, ip, Object.assign({ 'X-Device-Token': tablets[0].deviceToken }, JSON_HEADERS)) }),
    'Login del profesional de carga');
  const changed = mustOk(
    http.post(`${BASE_URL}/api/users/me/pin`, JSON.stringify({ currentPin: initialPin, newPin: pin }),
      { headers: tenantHeaders(prov, ip, Object.assign({ Authorization: `Bearer ${first.token}` }, JSON_HEADERS)) }),
    'Cambio del PIN inicial');
  prov.doctorToken = changed.token;
  prov.operatorId = operatorId;

  // PD-01: el sobre v2 debe llevar el keyId de la clave PÚBLICA de custodia activa (run.sh la importa al arrancar)
  const publicKey = mustOk(http.get(`${BASE_URL}/api/crypto/public-key`, { headers: tabletHeadersOf(prov, 0) }), 'Clave pública de custodia');
  if (publicKey.custody !== 'escrow' || !publicKey.keyId) throw new Error('El departamento no tiene clave de custodia biométrica: ejecute ./run.sh up.');
  prov.keyId = publicKey.keyId;

  // Comprobación previa: ningún documento de carga debe asociarse a una plantilla (las plantillas de demo
  // exigen campos concretos y falsearían la medición), y el flujo completo debe funcionar una vez
  const probe = uploadSync(prov, 0);
  if (probe.status !== 201) throw new Error(`La subida de comprobación falló (${probe.status}): ${probe.body}`);
  const doc = probe.json('document');
  if (doc.templateId) throw new Error('El PDF de carga se asoció a una plantilla de la demo: no se puede medir la firma libre.');
  http.del(`${BASE_URL}/api/documents/${doc.id}`, null, { headers: itHeaders });
  return prov;
}

export function itHeadersOf(prov, ip) {
  return tenantHeaders(prov, ip, Object.assign({ Authorization: `Bearer ${prov.itToken}` }, JSON_HEADERS));
}

/** Cabeceras de la tablet número n (profesional + token de dispositivo propio de la tablet). */
export function tabletHeadersOf(prov, n) {
  const tablet = prov.tablets[n % prov.tablets.length];
  return tenantHeaders(prov, fakeIp(1000 + n), {
    Authorization: `Bearer ${prov.doctorToken}`,
    'X-Device-Token': tablet.deviceToken,
    'Content-Type': 'application/json',
  });
}

// ── Subida del PDF (agente de impresión) ───────────────────────────────────
let uploadSeq = 0;
function uploadParts(prov) {
  uploadSeq += 1;
  const name = `carga-${__VU}-${uploadSeq}.pdf`;
  return {
    pdf: http.file(PDF, name, 'application/pdf'),
    originPc: `PC-CARGA-${__VU % 50}`,
    filename: name,
  };
}

// Subida como IT desde el panel: el agente real sube por mTLS (certificado de cliente) a través de nginx, que estas
// pruebas no levantan. El coste en el servidor es el mismo (misma ruta de procesado del PDF).
function agentHeaders(prov, ip) {
  return { 'X-Tenant-Id': prov.tenantId, Authorization: `Bearer ${prov.itToken}`, 'X-Forwarded-For': ip };
}

export function uploadSync(prov, agentN) {
  return http.post(`${BASE_URL}/api/documents/upload`, uploadParts(prov),
    { headers: agentHeaders(prov, fakeIp(agentN)), tags: { name: 'upload' } });
}

export function uploadAsync(prov, agentN) {
  return http.asyncRequest('POST', `${BASE_URL}/api/documents/upload`, uploadParts(prov),
    { headers: agentHeaders(prov, fakeIp(agentN)), tags: { name: 'upload' } });
}

// ── Flujo de firma de la tablet (claim → descarga → firma) ──────────────────
export function claimAndDownload(prov, docId, tabletN) {
  const headers = tabletHeadersOf(prov, tabletN);
  const claim = http.post(`${BASE_URL}/api/documents/${docId}/claim`, '{}', { headers, tags: { name: 'claim' } });
  if (claim.status !== 200) return { ok: false, step: 'claim', status: claim.status, body: claim.body };
  const body = claim.json();
  const dl = http.get(`${BASE_URL}/api/documents/${docId}/download`, { headers, responseType: 'binary', tags: { name: 'download' } });
  if (dl.status !== 200) return { ok: false, step: 'download', status: dl.status, body: '' };
  return { ok: true, headers, nonce: body.signNonce, version: body.document.version, sha256: crypto.sha256(dl.body, 'hex'), keyId: prov.keyId };
}

/** Sobre biométrico v2 estructuralmente válido con bytes ALEATORIOS: el servidor solo lo valida y lo guarda
 *  (nunca lo descifra) y el motor lo incrusta; la criptografía de la tablet (WebCrypto) no se mide aquí. */
export function fakeEnvelope(docId, nonce, sha256, keyId) {
  const envelope = {
    v: 2,
    alg: 'RSA-OAEP-256+A256GCM',
    keyId,
    binding: {
      documentId: docId,
      documentSha256: sha256,
      nonce,
      signatureSha256: [SIGNATURE_SHA256],
      evidence: [{ source: 'web-pointer', pointerTypes: ['touch'], sampleCount: 120, sampleRateHz: 60, pressureVaries: false, tiltAvailable: false }],
    },
    encryptedKey: encoding.b64encode(crypto.randomBytes(512)),   // RSA de 4096 bits (ADR-0001)
    iv: encoding.b64encode(crypto.randomBytes(12)),
    ciphertext: encoding.b64encode(crypto.randomBytes(16384)),
  };
  return encoding.b64encode(JSON.stringify(envelope));
}

export function signBody(docId, claimed) {
  return JSON.stringify({
    elements: [{ tipo: 'firma', pagina: 1, x: 60, y: 160, width: 200, height: 80, valor: SIGNATURE_DATA_URL }],
    version: claimed.version,
    encryptedVector: fakeEnvelope(docId, claimed.nonce, claimed.sha256, claimed.keyId),
  });
}

/** Firma el documento (ya reclamado). Devuelve la respuesta HTTP; el tiempo es el de res.timings.duration. */
export function sign(docId, claimed) {
  return http.post(`${BASE_URL}/api/documents/${docId}/sign`, signBody(docId, claimed),
    { headers: claimed.headers, tags: { name: 'sign' }, timeout: '60s' });
}

/** ¿La firma terminó bien y el PDF salió sellado con sello de tiempo de la TSA (no «sin sello»)? */
export function signedAndStamped(res) {
  if (res.status !== 200) return false;
  const body = String(res.body);
  return body.includes('"status":"COMPLETED"') && body.includes('STAMPED') && !body.includes('UNAVAILABLE');
}

// ── Cliente socket.io mínimo sobre WebSocket (protocolo Engine.IO v4) ───────
// k6 no trae socket.io: se habla el protocolo directamente. Paquetes: «0{...}» abre, «40{auth}» entra al
// espacio de nombres, «40{sid}» confirma, «44{...}» rechaza, «2» ping del servidor (se responde «3»),
// «42["evento", datos]» evento. Se usa el transporte WebSocket directo; el cliente real empieza con
// long-polling y sube a WebSocket (limitación documentada en el informe).
export const socketConnectMs = new Trend('socket_conexion_ms', true);
export const socketConnected = new Counter('socket_conectados');
export const socketRejected = new Counter('socket_rechazados');
export const socketDropped = new Counter('socket_caidas');

/**
 * Abre una «tablet» (socket autenticado con la sesión del profesional). Devuelve { ready, close, ws }:
 * `ready` se resuelve con el tiempo de conexión en ms cuando el servidor confirma el espacio de nombres, y se
 * rechaza si el servidor lo rechaza o la conexión se cierra antes. `onEvent(nombre, datos)` se llama en cada evento.
 */
export function openTablet(prov, onEvent, opts) {
  const options = opts || {};
  const started = Date.now();
  const ws = new WebSocket(`${WS_URL}/socket.io/?EIO=4&transport=websocket`);
  let connected = false;
  let closedByUs = false;
  let settle;
  const ready = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  // Una tablet que no llega a conectar en 10 s es un fallo, no una espera infinita
  setTimeout(() => settle.reject(new Error('timeout: el servidor no confirmó la conexión en 10 s')), 10000);

  ws.addEventListener('message', (event) => {
    const data = String(event.data);
    if (data.startsWith('0')) {
      ws.send(`40${JSON.stringify({ token: prov.doctorToken, tenantId: prov.tenantId })}`);
    } else if (data === '2') {
      ws.send('3');
    } else if (data.startsWith('40')) {
      connected = true;
      const ms = Date.now() - started;
      socketConnectMs.add(ms);
      socketConnected.add(1);
      settle.resolve(ms);
    } else if (data.startsWith('44')) {
      socketRejected.add(1);
      settle.reject(new Error(`socket rechazado: ${data.slice(0, 120)}`));
    } else if (data.startsWith('42')) {
      try {
        const parsed = JSON.parse(data.slice(2));
        if (onEvent) onEvent(parsed[0], parsed[1], Date.now());
      } catch (e) { /* paquete no JSON: se ignora */ }
    }
  });
  ws.addEventListener('error', (e) => settle.reject(new Error(`error de WebSocket: ${e && e.error ? e.error() : 'desconocido'}`)));
  ws.addEventListener('close', () => {
    if (connected && !closedByUs) {
      socketDropped.add(1);
      if (options.onDrop) options.onDrop();
    }
    settle.reject(new Error('socket cerrado antes de conectar'));
  });
  return { ready, ws, close: () => { closedByUs = true; ws.close(); } };
}

export const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** '90s', '5m', '1h', '1h30m' → milisegundos (para los bucles que gestionan su propio tiempo). */
export function parseDuration(text) {
  const units = { s: 1000, m: 60000, h: 3600000 };
  let total = 0;
  for (const m of String(text).matchAll(/(\d+)([smh])/g)) total += Number(m[1]) * units[m[2]];
  if (total <= 0) throw new Error(`Duración no válida: ${text}`);
  return total;
}

/** Espera a que `predicate()` sea verdadero (comprobado cada 10 ms) o a que pasen `timeoutMs`. */
export async function waitFor(predicate, timeoutMs) {
  const limit = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > limit) return false;
    await sleepMs(10);
  }
  return true;
}
