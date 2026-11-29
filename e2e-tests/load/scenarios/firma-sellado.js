// Objetivo: «Firma enviada → PDF sellado con TSA» p95 ≤ 5 s y p99 ≤ 10 s, contra una TSA simulada con 300 ms de
// latencia (docs/PLAN_REMEDIACION.md, Objetivos no funcionales).
//
// Cada iteración es el ciclo de una firma en una tablet: el agente sube el PDF, la tablet lo reclama y lo descarga
// (claim + download) y envía la firma (POST /api/documents/:id/sign). Lo que se mide es esa última petición: desde
// que se envía hasta que el backend responde con el documento COMPLETED y el PDF sellado con sello de tiempo
// (el backend llama al motor, que aplana, incrusta la biometría y sella pidiendo el sello de tiempo a la TSA
// simulada). Las demás peticiones del ciclo forman parte de la carga pero no de la métrica.
//
// Dos escenarios, uno detrás de otro:
//   normal    30 firmas/min (el ritmo del hospital mediano del plan) durante LOAD_K6_DURATION (3m por defecto).
//             Es el que se compara con los objetivos.
//   escalera  tasa creciente de firmas/s para ver DÓNDE se degrada el sellado (capacidad, no objetivo).
//             Pasos de LOAD_K6_STEP (1m): 1, 2, 3, 4, 6 y 8 firmas/s. LOAD_K6_LADDER=0 la omite.
//
// La firma lleva un sobre biométrico estructuralmente válido con bytes aleatorios (ver lib/common.js).
import exec from 'k6/execution';
import { check } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import {
  claimAndDownload, flowErrors, parseDuration, provision, sign, signedAndStamped, uploadSync,
} from '../lib/common.js';

const DURATION = __ENV.LOAD_K6_DURATION || '3m';
const STEP = __ENV.LOAD_K6_STEP || '1m';
const LADDER = (__ENV.LOAD_K6_LADDER || '1') !== '0';
const RATE_PER_MIN = Number(__ENV.LOAD_K6_RATE_PER_MIN || 30);
const LADDER_RATES = (__ENV.LOAD_K6_LADDER_RATES || '1,2,3,4,6,8').split(',').map(Number);
const AGENT_STATIONS = 4000; // estaciones de impresión simuladas (una IP cada una; ver fakeIp)

const sealMs = new Trend('sellado_ms', true);            // firma enviada → respuesta con el PDF sellado
const signedOk = new Counter('firmas_ok');
const signedFail = new Counter('firmas_fallidas');
const prepFail = new Counter('preparacion_fallida');     // fallos de subida, reclamo o descarga (antes de firmar)

const scenarios = {
  normal: {
    executor: 'constant-arrival-rate', rate: RATE_PER_MIN, timeUnit: '1m', duration: DURATION,
    preAllocatedVUs: 20, maxVUs: 100, exec: 'cicloDeFirma',
  },
};
const STEP_S = parseDuration(STEP) / 1000;
const RAMP_S = Math.min(5, STEP_S / 2); // subida corta entre pasos: cada paso es (casi) una meseta a la tasa indicada
const NORMAL_S = Math.ceil(parseDuration(DURATION) / 1000);
const LADDER_START_S = NORMAL_S + 60; // tras «normal» y un respiro para que el motor se vacíe
if (LADDER) {
  scenarios.escalera = {
    executor: 'ramping-arrival-rate', startRate: 0, timeUnit: '1s', startTime: `${LADDER_START_S}s`,
    stages: LADDER_RATES.flatMap((target) => [
      { target, duration: `${RAMP_S}s` },
      { target, duration: `${STEP_S - RAMP_S}s` },
    ]),
    preAllocatedVUs: 50, maxVUs: 600, exec: 'cicloDeFirma',
  };
}

/** Paso (firmas/s) de la escalera en que cae el instante `t` (ms desde el inicio de la escalera). */
function stepAt(elapsedMs) {
  return LADDER_RATES[Math.min(LADDER_RATES.length - 1, Math.max(0, Math.floor(elapsedMs / (STEP_S * 1000))))];
}

const thresholds = {
  // Referencia del plan (solo el escenario «normal»)
  'sellado_ms{escenario:normal}': ['p(95)<5000', 'p(99)<10000'],
  'firmas_fallidas{escenario:normal}': ['count==0'],
  'firmas_ok{escenario:normal}': ['count>0'], // sin muestras, los umbrales de latencia se cumplirían en vacío
};
// La escalera es un estudio de capacidad, no un objetivo: estos umbrales (los mismos del plan, por paso) solo sirven
// para que el resumen muestre la latencia y los fallos de cada paso; el primero en ✗ marca dónde se degrada.
if (LADDER) {
  for (const rate of LADDER_RATES) {
    thresholds[`sellado_ms{escenario:escalera,paso:${rate}}`] = ['p(95)<5000', 'p(99)<10000'];
    thresholds[`firmas_fallidas{escenario:escalera,paso:${rate}}`] = ['count==0'];
  }
}

export const options = {
  scenarios,
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max', 'count'],
  thresholds,
};

export function setup() {
  return provision();
}

export function cicloDeFirma(prov) {
  const tags = { escenario: exec.scenario.name };
  if (exec.scenario.name === 'escalera') tags.paso = String(stepAt(Date.now() - exec.scenario.startTime));
  const agentN = Math.floor(Math.random() * AGENT_STATIONS);
  const up = uploadSync(prov, agentN);
  if (up.status !== 201) {
    prepFail.add(1, tags);
    flowErrors.add(1, tags);
    return;
  }
  const docId = up.json('document').id;
  const claimed = claimAndDownload(prov, docId, exec.vu.idInTest);
  if (!claimed.ok) {
    prepFail.add(1, tags);
    flowErrors.add(1, tags);
    return;
  }

  const res = sign(docId, claimed);
  sealMs.add(res.timings.duration, tags);
  const ok = check(res, { 'firmado y sellado con TSA': signedAndStamped }, tags);
  if (ok) {
    signedOk.add(1, tags);
  } else {
    signedFail.add(1, Object.assign({ status: String(res.status) }, tags));
    flowErrors.add(1, tags);
    if (exec.scenario.iterationInTest % 20 === 0) console.error(`firma fallida (${res.status}): ${String(res.body).slice(0, 200)}`);
  }
}
