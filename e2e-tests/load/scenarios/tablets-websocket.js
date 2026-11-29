// Objetivo: «Tablets conectadas por servidor: 150 simultáneas» (docs/PLAN_REMEDIACION.md, Objetivos no funcionales).
// La orden de T-00.9 decía 40 tablets y la tabla del plan 150: se sube la escalera hasta 150 (por defecto
// 10, 25, 50, 75, 100, 125 y 150) y se mide en cada escalón dónde empieza a degradarse.
//
// Cada tablet mantiene un socket autenticado y, como la real, recarga la bandeja 300 ms después de cada
// document:new o document:updated PENDING (lib/tablet.js). Con N tablets, cada evento provoca N recargas casi
// simultáneas: es el efecto «manada» del diseño actual (el evento no lleva datos, L4), y es lo que degrada primero.
// Un grupo de 5 tablets observadoras sube un PDF cada 10 s (30 documentos/min) y mide cuándo lo ve (pdf_visible_ms),
// etiquetado con el escalón (`nivel`) en que ocurrió la subida.
//
// Después de la escalera, el escenario «tormenta» conecta todas las tablets a la vez (p. ej. tras reiniciar el
// servidor o caerse el wifi) para medir el coste del apretón de manos con el máximo de conexiones simultáneas.
//
//   LOAD_K6_LEVELS=10,25,50,75,100,125,150   escalones (conexiones totales)
//   LOAD_K6_HOLD=50s                         tiempo en cada escalón (tras 10 s de subida)
//   LOAD_K6_STORM=1                          0 omite la tormenta de conexiones
//   LOAD_K6_BACKLOG=0                        documentos PENDING que ya hay en la bandeja al empezar. Cada recarga
//                                            de bandeja devuelve (hasta 500) documentos: con una bandeja llena el efecto
//                                            «manada» pesa mucho más. Se suben en setup() y no se borran: úselo en un
//                                            stack propio (run.sh up / down), no antes de otros escenarios.
import exec from 'k6/execution';
import { observeUntil, listenUntil } from '../lib/tablet.js';
import { flowErrors, openTablet, parseDuration, provision, sleepMs, uploadSync } from '../lib/common.js';

const LEVELS = (__ENV.LOAD_K6_LEVELS || '10,25,50,75,100,125,150').split(',').map(Number);
const HOLD = __ENV.LOAD_K6_HOLD || '50s';
const STORM = (__ENV.LOAD_K6_STORM || '1') !== '0';
const BACKLOG = Number(__ENV.LOAD_K6_BACKLOG || 0);
const OBSERVERS = 5;
const EVERY_MS = 10000;
const RAMP_S = 10;
const holdS = parseDuration(HOLD) / 1000;
const stepS = RAMP_S + holdS;
const ladderMs = LEVELS.length * stepS * 1000;
const maxLevel = Math.max(...LEVELS);

/** Escalón (conexiones totales) vigente a los `elapsedMs` de empezar la escalera. */
function levelAt(elapsedMs) {
  const i = Math.min(LEVELS.length - 1, Math.max(0, Math.floor(elapsedMs / (stepS * 1000))));
  return LEVELS[i];
}

const scenarios = {
  // Las tablets de relleno suben por escalones (cada una abre su socket y lo mantiene hasta el final de la escalera)
  tablets: {
    executor: 'ramping-vus', startVUs: 0, gracefulRampDown: '5s', gracefulStop: '15s', exec: 'tablet',
    stages: LEVELS.flatMap((level) => [
      { target: Math.max(0, level - OBSERVERS), duration: `${RAMP_S}s` },
      { target: Math.max(0, level - OBSERVERS), duration: `${holdS}s` },
    ]),
  },
  observadoras: {
    executor: 'per-vu-iterations', vus: OBSERVERS, iterations: 1, maxDuration: `${Math.ceil(ladderMs / 1000) + 120}s`, exec: 'observadora',
  },
};
if (STORM) {
  scenarios.tormenta = {
    executor: 'per-vu-iterations', vus: maxLevel, iterations: 1, startTime: `${Math.ceil(ladderMs / 1000) + 30}s`, maxDuration: '120s', exec: 'tormenta',
  };
}

const thresholds = {
  socket_rechazados: ['count==0'],
  socket_caidas: ['count==0'],
  flujo_errores: ['count==0'],
  pdf_medidos: ['count>0'], // sin muestras, los umbrales de pdf_visible_ms se cumplirían en vacío
};
// Referencia del plan (p95 ≤ 3 s para ver el PDF) en cada escalón
for (const level of LEVELS) thresholds[`pdf_visible_ms{nivel:${level}}`] = ['p(95)<3000'];
if (STORM) thresholds['socket_conexion_ms{scenario:tormenta}'] = ['p(95)<5000'];

export const options = {
  scenarios,
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max', 'count'],
  setupTimeout: '10m',
  thresholds,
};

export function setup() {
  const prov = provision();
  for (let i = 0; i < BACKLOG; i++) { // una «estación» distinta cada 50 PDF: el limitador de subida es de 100 por IP
    const res = uploadSync(prov, 3000 + Math.floor(i / 50));
    if (res.status !== 201) throw new Error(`No se pudo crear la bandeja inicial (${res.status}): ${String(res.body).slice(0, 200)}`);
  }
  return prov;
}

export async function tablet(prov) {
  const endAt = exec.scenario.startTime + ladderMs;
  if (Date.now() >= endAt - 1000) { // fin de la escalera: sin reconexiones mientras k6 baja los VU
    await sleepMs(1000);
    return;
  }
  await listenUntil(prov, __VU, endAt, () => ({ nivel: String(levelAt(Date.now() - exec.scenario.startTime)) }));
}

export async function observadora(prov) {
  const start = exec.scenario.startTime;
  const endAt = start + ladderMs;
  const offset = Math.floor(((__VU % OBSERVERS) / OBSERVERS) * EVERY_MS);
  await observeUntil(prov, __VU, endAt, EVERY_MS, (t) => ({ nivel: String(levelAt(t - start)) }), offset);
}

export async function tormenta(prov) {
  const tablet = openTablet(prov, null);
  try {
    await tablet.ready;
  } catch (e) {
    flowErrors.add(1);
    console.error(`tormenta ${__VU}: ${e.message}`);
    return;
  }
  await sleepMs(20000); // se mantienen conectadas 20 s para que el servidor las atienda a todas
  tablet.close();
}
