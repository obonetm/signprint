// Objetivo: «PDF impreso → visible en la tablet» p95 ≤ 3 s (docs/rendimiento-base.md, Objetivos no funcionales).
//
// Modelo: el agente de impresión de una estación sube el PDF (POST /api/documents/upload con la clave del agente);
// el backend avisa por socket (document:new) a todas las tablets del departamento; cada tablet, como la real
// (frontend-tablet/src/features/documents/hooks/useDocuments.ts), espera 300 ms (debounce) y recarga la bandeja
// (GET /api/documents?status=PENDING&limit=500). «Visible» = desde que el agente envía el PDF hasta que la
// bandeja de una tablet ya lo contiene. No incluye la cola de impresión de Windows ni el tiempo del agente.
//
// 5 tablets «observadoras» suben un PDF cada 10 s (= 30 documentos/min, la carga sostenida del plan) y miden el
// suyo; 5 tablets «oyentes» solo reaccionan a los eventos (suman carga). Cada documento medido se borra al
// terminar (IT) para que la bandeja no crezca, como si se firmara.
//
//   LOAD_K6_DURATION=3m        duración (por defecto 3m)
//   LOAD_K6_OBSERVERS=5        tablets que suben y miden
//   LOAD_K6_LISTENERS=5        tablets que solo escuchan
//   LOAD_K6_UPLOAD_EVERY_S=10  segundos entre subidas de cada observadora
import { listenUntil, observeUntil } from '../lib/tablet.js';
import { parseDuration, provision } from '../lib/common.js';

const DURATION = __ENV.LOAD_K6_DURATION || '3m';
const OBSERVERS = Number(__ENV.LOAD_K6_OBSERVERS || 5);
const LISTENERS = Number(__ENV.LOAD_K6_LISTENERS || 5);
const EVERY_MS = Number(__ENV.LOAD_K6_UPLOAD_EVERY_S || 10) * 1000;
const durationMs = parseDuration(DURATION);
const maxDuration = `${Math.ceil(durationMs / 1000) + 120}s`;

export const options = {
  scenarios: {
    observadoras: { executor: 'per-vu-iterations', vus: OBSERVERS, iterations: 1, maxDuration, exec: 'observadora' },
    oyentes: { executor: 'per-vu-iterations', vus: LISTENERS, iterations: 1, maxDuration, exec: 'oyente' },
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max', 'count'],
  // Referencia: el plan pide p95 ≤ 3 s. Hoy se informan y no hacen fallar la ejecución (run.sh ignora el código 99)
  thresholds: {
    pdf_visible_ms: ['p(95)<3000'],
    pdf_medidos: ['count>0'], // sin muestras, el umbral de arriba se cumpliría en vacío
    flujo_errores: ['count==0'],
    http_req_failed: ['rate<0.01'],
  },
};

export function setup() {
  return provision();
}

export async function oyente(prov) {
  await listenUntil(prov, __VU, Date.now() + durationMs + 5000);
}

export async function observadora(prov) {
  const endAt = Date.now() + durationMs;
  const offset = Math.floor(((__VU % OBSERVERS) / OBSERVERS) * EVERY_MS);
  await observeUntil(prov, __VU, endAt, EVERY_MS, () => ({}), offset);
}
