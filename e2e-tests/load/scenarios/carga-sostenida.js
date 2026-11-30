// Objetivo: «Carga sostenida: 30 documentos por minuto durante 1 h sin errores» (docs/rendimiento-base.md).
//
// Ciclo completo de cada documento, a 30 por minuto de forma constante: el agente sube el PDF, la tablet lo reclama
// y descarga, se firma y el motor sella con la TSA simulada (300 ms). Mientras tanto hay LOAD_K6_TABLETS tablets
// conectadas por socket (40 por defecto) que recargan la bandeja con cada aviso, como las reales (lib/tablet.js).
// Se vigilan los errores, la latencia de sellado y su evolución en el tiempo (una etiqueta `ventana` por tramo:
// una deriva hacia arriba delataría fugas de memoria o crecimiento de la BD y del disco).
//
// La línea base usa 5 minutos. La prueba completa del plan (1 hora):
//   LOAD_K6_DURATION=1h ./run.sh run carga-sostenida
//
//   LOAD_K6_DURATION=5m      duración
//   LOAD_K6_RATE_PER_MIN=30  documentos por minuto
//   LOAD_K6_TABLETS=40       tablets conectadas
import exec from 'k6/execution';
import { check } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import {
  claimAndDownload, flowErrors, parseDuration, provision, sign, signedAndStamped, uploadSync,
} from '../lib/common.js';
import { listenUntil } from '../lib/tablet.js';

const DURATION = __ENV.LOAD_K6_DURATION || '5m';
const RATE_PER_MIN = Number(__ENV.LOAD_K6_RATE_PER_MIN || 30);
const TABLETS = Number(__ENV.LOAD_K6_TABLETS || 40);
const AGENT_STATIONS = 4000; // estaciones de impresión simuladas (una IP cada una; ver fakeIp)
const durationMs = parseDuration(DURATION);
// Tramos de la evolución en el tiempo: de 1 min hasta 10 min de prueba; de 10 min en pruebas largas
const windowMs = durationMs <= 600000 ? 60000 : 600000;
const windows = Math.ceil(durationMs / windowMs);

const sealMs = new Trend('sellado_ms', true);        // firma enviada → PDF sellado
const cycleMs = new Trend('ciclo_ms', true);         // subida + reclamo + descarga + firma, de principio a fin
const docsOk = new Counter('documentos_completados');
const docsFail = new Counter('documentos_fallidos');

const thresholds = {
  // Referencia del plan: sin errores durante toda la prueba y sellado dentro de los objetivos de latencia
  documentos_fallidos: ['count==0'],
  documentos_completados: ['count>0'], // sin muestras, los umbrales de latencia se cumplirían en vacío
  flujo_errores: ['count==0'],
  http_req_failed: ['rate<0.01'],
  sellado_ms: ['p(95)<5000', 'p(99)<10000'],
  socket_caidas: ['count==0'],
};
// Umbrales siempre ciertos: solo sirven para que k6 materialice la métrica de cada tramo en el resumen
for (let w = 0; w < windows; w++) thresholds[`sellado_ms{ventana:${w}}`] = ['p(95)<1000000'];

export const options = {
  scenarios: {
    tablets: {
      executor: 'per-vu-iterations', vus: TABLETS, iterations: 1, maxDuration: `${Math.ceil(durationMs / 1000) + 120}s`, exec: 'tablet',
    },
    carga: {
      executor: 'constant-arrival-rate', rate: RATE_PER_MIN, timeUnit: '1m', duration: DURATION,
      preAllocatedVUs: 20, maxVUs: 200, exec: 'documento',
    },
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max', 'count'],
  thresholds,
};

export function setup() {
  return provision();
}

export async function tablet(prov) {
  await listenUntil(prov, __VU, Date.now() + durationMs + 5000);
}

export function documento(prov) {
  const t0 = Date.now();
  const elapsed = t0 - exec.scenario.startTime;
  const tags = { ventana: String(Math.min(windows - 1, Math.floor(elapsed / windowMs))) };

  const up = uploadSync(prov, Math.floor(Math.random() * AGENT_STATIONS));
  if (up.status !== 201) {
    docsFail.add(1, tags);
    flowErrors.add(1, tags);
    return;
  }
  const docId = up.json('document').id;
  const claimed = claimAndDownload(prov, docId, exec.vu.idInTest);
  if (!claimed.ok) {
    docsFail.add(1, tags);
    flowErrors.add(1, tags);
    return;
  }
  const res = sign(docId, claimed);
  sealMs.add(res.timings.duration, tags);
  if (check(res, { 'firmado y sellado con TSA': signedAndStamped }, tags)) {
    docsOk.add(1, tags);
    cycleMs.add(Date.now() - t0, tags);
  } else {
    docsFail.add(1, tags);
    flowErrors.add(1, tags);
    console.error(`firma fallida (${res.status}): ${String(res.body).slice(0, 200)}`);
  }
}
