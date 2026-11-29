// Comportamiento de una tablet y de una «tablet observadora» (que además sube PDF y mide cuándo lo ve),
// compartido por los escenarios pdf-a-tablet y tablets-websocket.
//
// La tablet real (frontend-tablet/src/features/documents/hooks/useDocuments.ts) mantiene un socket abierto y, ante `document:new`
// o `document:updated` con estado PENDING, espera 300 ms (debounce) y recarga la bandeja con
// GET /api/documents?status=PENDING&limit=500. Los eventos `document:locked` y `document:completed` no recargan.
import http from 'k6/http';
import { check } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import {
  BASE_URL, flowErrors, itHeadersOf, openTablet, sleepMs, tabletHeadersOf, uploadAsync, waitFor,
} from './common.js';

export const REFETCH_DEBOUNCE_MS = 300; // igual que REFETCH_DEBOUNCE_MS de useDocuments.ts

export const visibleMs = new Trend('pdf_visible_ms', true);      // objetivo del plan: PDF impreso → visible en la tablet
export const eventMs = new Trend('pdf_evento_ms', true);         // subida enviada → evento recibido en la tablet
export const uploadMs = new Trend('pdf_subida_ms', true);        // subida enviada → respuesta 201
export const listMs = new Trend('bandeja_recarga_ms', true);     // duración de la recarga de la bandeja
export const measured = new Counter('pdf_medidos');

/**
 * Una tablet: socket abierto y recarga de la bandeja con debounce. `hooks.seen(nombre, datos, t)` se llama en cada
 * evento y `hooks.afterRefetch(respuesta, t)` tras cada recarga; `tags()` devuelve las etiquetas de las métricas.
 */
export function tabletSession(prov, tabletN, hooks, tags) {
  const hook = hooks || {};
  const tagsNow = tags || (() => ({}));
  let refetchTimer = null;
  const refetch = async () => {
    refetchTimer = null;
    const res = await http.asyncRequest('GET', `${BASE_URL}/api/documents?status=PENDING&limit=500&_t=${Date.now()}`, null,
      { headers: tabletHeadersOf(prov, tabletN), tags: { name: 'bandeja' } });
    listMs.add(res.timings.duration, tagsNow());
    if (!check(res, { 'bandeja 200': (r) => r.status === 200 })) flowErrors.add(1);
    if (hook.afterRefetch) hook.afterRefetch(res, Date.now());
  };
  return openTablet(prov, (name, payload, t) => {
    if (hook.seen) hook.seen(name, payload, t);
    const pending = name === 'document:new' || (name === 'document:updated' && payload && payload.status === 'PENDING');
    if (pending) {
      if (refetchTimer !== null) clearTimeout(refetchTimer);
      refetchTimer = setTimeout(refetch, REFETCH_DEBOUNCE_MS);
    }
  });
}

/** Tablet que solo escucha y recarga la bandeja (suma carga) hasta `endAt` (ms desde la época). */
export async function listenUntil(prov, tabletN, endAt, tags) {
  const tablet = tabletSession(prov, tabletN, null, tags);
  try {
    await tablet.ready;
  } catch (e) {
    flowErrors.add(1);
    console.error(`tablet ${tabletN}: ${e.message}`);
    return;
  }
  await sleepMs(Math.max(0, endAt - Date.now()));
  tablet.close();
}

/**
 * Tablet observadora: sube un PDF cada `everyMs` (como el agente de una estación de impresión) hasta `endAt` y mide
 * cuándo lo recibe por socket y cuándo su bandeja ya lo contiene. Borra el documento después (IT) para que la
 * bandeja no crezca, como si se firmara. `tagsAt(t)` da las etiquetas de la medida según el instante de la subida.
 */
export async function observeUntil(prov, vuN, endAt, everyMs, tagsAt, offsetMs) {
  const arrivals = new Map(); // id → instante en que llegó document:new
  const listedAt = new Map(); // id → instante en que la bandeja ya lo contenía
  const tablet = tabletSession(prov, vuN, {
    seen: (name, payload, t) => { if (name === 'document:new' && payload && !arrivals.has(payload.id)) arrivals.set(payload.id, t); },
    afterRefetch: (res, t) => {
      if (res.status !== 200) return;
      for (const doc of res.json()) if (!listedAt.has(doc.id)) listedAt.set(doc.id, t);
    },
  }, () => tagsAt(Date.now()));
  try {
    await tablet.ready;
  } catch (e) {
    flowErrors.add(1);
    console.error(`observadora ${vuN}: ${e.message}`);
    return;
  }

  await sleepMs(offsetMs || 0); // desfase entre observadoras: las subidas no coinciden todas en el mismo instante
  while (Date.now() < endAt) {
    const cycleStart = Date.now();
    const tags = tagsAt(cycleStart);
    const res = await uploadAsync(prov, vuN);
    uploadMs.add(Date.now() - cycleStart, tags);
    if (!check(res, { 'subida 201': (r) => r.status === 201 })) {
      flowErrors.add(1, tags);
    } else {
      const id = res.json('document').id;
      if (await waitFor(() => arrivals.has(id), 15000)) eventMs.add(arrivals.get(id) - cycleStart, tags);
      if (await waitFor(() => listedAt.has(id), 15000)) {
        visibleMs.add(listedAt.get(id) - cycleStart, tags);
        measured.add(1, tags);
      } else {
        flowErrors.add(1, tags); // nunca llegó a verse en la bandeja
      }
      http.del(`${BASE_URL}/api/documents/${id}`, null, { headers: itHeadersOf(prov, '10.249.0.1'), tags: { name: 'borrar' } });
    }
    await sleepMs(Math.max(0, everyMs - (Date.now() - cycleStart)));
  }
  tablet.close();
}
