// ============================================================================
// Service Worker — ClinicSign (PWA Offline-First)
// ============================================================================
// This SW implements a Network-First strategy for static assets (app shell).
// API calls are NETWORK-ONLY: nothing under /api/ is ever stored in Cache Storage,
// so a shared tablet never serves the previous user's data (M5-a).
//
// NOTE: This is a foundational SW.  Future iterations will add:
//   - Background sync for pending mutations (via SyncManager)
//   - Push notifications for new documents
//   - Periodic cache cleanup
// ============================================================================

// v3: al activarse borra la caché v2, que contenía respuestas de /api/
const CACHE_NAME = 'clinical-ps-v3';

// App shell resources to pre-cache on install
const APP_SHELL = [
  '/',
  '/index.html',
];

// ── Install: Pre-cache the app shell ─────────────────────────────────────
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      console.log('[SW] Pre-caching app shell');
      return cache.addAll(APP_SHELL);
    })
  );
  // Activate immediately without waiting for existing tabs to close
  self.skipWaiting();
});

// ── Activate: Clean up old caches ────────────────────────────────────────
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames
          .filter((name) => name !== CACHE_NAME)
          .map((name) => {
            console.log('[SW] Deleting old cache:', name);
            return caches.delete(name);
          })
      );
    })
  );
  // Take control of all clients immediately
  self.clients.claim();
});

// ── Fetch: Strategy routing ──────────────────────────────────────────────
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Skip non-GET requests (mutations go through IndexedDB outbox)
  if (request.method !== 'GET') return;

  // Skip non-http(s) schemes (e.g. chrome-extension://)
  if (!url.protocol.startsWith('http')) return;

  // API calls → Network-Only: datos clínicos y de sesión nunca se guardan en caché
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(networkOnly(request));
    return;
  }

  // Static assets → Network-First (always serve fresh builds, fallback to cache offline)
  event.respondWith(networkFirst(request));
});

// ── Network-Only strategy (API) ──────────────────────────────────────────
async function networkOnly(request) {
  try {
    return await fetch(request);
  } catch {
    return new Response(
      JSON.stringify({ error: 'Sin conexión con el servidor.' }),
      { status: 503, headers: { 'Content-Type': 'application/json' } }
    );
  }
}

// ── Network-First strategy (static assets) ───────────────────────────────
async function networkFirst(request) {
  try {
    const networkResponse = await fetch(request);
    // Cache static responses for offline fallback
    if (networkResponse.ok) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(request, networkResponse.clone());
      return networkResponse;
    } else {
      // Si el servidor responde con error (502, 503) intentar usar la caché
      const cached = await caches.match(request);
      if (cached) return cached;
      return networkResponse;
    }
  } catch {
    // Network failed → try cache
    const cached = await caches.match(request);
    if (cached) return cached;

    return new Response(
      JSON.stringify({ error: 'Sin conexión. Los datos mostrados pueden no estar actualizados.' }),
      {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }
}

// ── Background Sync: Replay Logic ────────────────────────────────────────

self.addEventListener('sync', (event) => {
  if (event.tag === 'sync-signatures') {
    console.log('[SW] Sincronización en segundo plano iniciada para firmas');
    event.waitUntil(runSignatureSync());
  }
});

// ROB-7: Background Sync no existe en Safari/iPadOS ni en Firefox. La página pide la misma sincronización por
// mensaje al volver la conexión, al volver a primer plano y cada minuto mientras haya firmas pendientes.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SYNC_SIGNATURES') {
    event.waitUntil(runSignatureSync().catch(() => undefined)); // se reintenta en la próxima petición
  }
});

// Una sola sincronización a la vez (evento sync y mensajes de la página): una firma nunca se envía dos veces
let signatureSyncInFlight = null;
function runSignatureSync() {
  if (!signatureSyncInFlight) {
    signatureSyncInFlight = syncSignatures().finally(() => { signatureSyncInFlight = null; });
  }
  return signatureSyncInFlight;
}

async function syncSignatures() {
  const db = await openIDB();
  const pendingMutations = await getAllPendingMutations(db);

  if (pendingMutations.length === 0) {
    console.log('[SW] No hay firmas pendientes de sincronizar');
    return;
  }

  console.log(`[SW] Sincronizando ${pendingMutations.length} firmas...`);

  let retryable = 0;      // errores transitorios: se reintenta todo el sync más tarde
  let authRequired = 0;   // token caducado o rechazado: lo renueva la página al iniciar sesión

  for (const mutation of pendingMutations) {
    if (mutation.type !== 'SIGN') continue;

    // Departamento y token se guardaron junto a la mutación: el SW no puede leer localStorage
    const headers = { 'Content-Type': 'application/json' };
    if (mutation.tenantId) headers['X-Tenant-Id'] = mutation.tenantId;
    // H-2: la firma exige el token de dispositivo de la tablet que reclamó el documento
    if (mutation.deviceToken) headers['X-Device-Token'] = mutation.deviceToken;
    // ADR-0016: un sobre sellado lleva dentro la sesión del profesional; las firmas antiguas en claro, su JWT aparte
    const sealed = typeof mutation.sealed === 'string' && mutation.sealed.length > 0;
    if (!sealed && mutation.authToken) headers['Authorization'] = `Bearer ${mutation.authToken}`;
    const url = sealed ? `/api/documents/${mutation.documentId}/sign-sealed` : `/api/documents/${mutation.documentId}/sign`;

    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: sealed ? mutation.sealed : mutation.payload,
      });
    } catch (err) {
      // Sin red: el resto fallará igual, se corta y se reintenta después
      console.error(`[SW] Sin conexión sincronizando doc ${mutation.documentId}:`, err);
      retryable++;
      break;
    }

    // T-07.5: tablet bloqueada o dada de baja: se borra toda la cola local y la página vuelve a la entrada
    const errorData = response.ok ? {} : await response.clone().json().catch(() => ({}));
    if (response.status === 403 && errorData.code === 'DEVICE_BLOCKED') {
      console.warn('[SW] Tablet bloqueada en el inventario: se borra la cola local.');
      await wipeQueue(db);
      const all = await self.clients.matchAll();
      all.forEach(client => client.postMessage({ type: 'DEVICE_BLOCKED' }));
      return;
    }

    if (response.ok) {
      console.log(`[SW] Firma sincronizada con éxito para doc: ${mutation.documentId}`);
      await deleteMutation(db, mutation.localId);
    } else if (sealed && response.status === 401) {
      // ADR-0016: la sesión del sobre no vale (más de 12 h o falsificada): volver a entrar no lo arregla
      console.warn(`[SW] Firma sellada rechazada (${errorData.code || 401}) para doc ${mutation.documentId}. Moviendo a conflictos.`);
      await moveToConflict(db, mutation, errorData.error || 'La firma sin conexión llegó fuera de plazo.');
    } else if (response.status === 401 || response.status === 403) {
      console.warn(`[SW] Sesión no válida (${response.status}) para doc ${mutation.documentId}. Se conserva la firma.`);
      authRequired++;
    } else if (response.status >= 400 && response.status < 500) {
      // 409 (conflicto OCC) y otros 4xx: reintentar no lo arregla, se aparta para revisión
      console.warn(`[SW] Rechazada (${response.status}) para doc ${mutation.documentId}. Moviendo a conflictos.`);
      await moveToConflict(db, mutation, errorData.error || `Rechazada por el servidor (${response.status})`);
    } else {
      // 5xx: transitorio. Se sigue con las demás para que una mala no bloquee la cola.
      console.error(`[SW] Error del servidor (${response.status}) sincronizando doc: ${mutation.documentId}.`);
      retryable++;
    }
  }

  const clients = await self.clients.matchAll();
  if (authRequired > 0) {
    clients.forEach(client => client.postMessage({ type: 'SYNC_AUTH_REQUIRED', count: authRequired }));
  }
  if (retryable > 0) {
    // Forzar reintento del evento de sync por parte del navegador
    throw new Error('Sincronización incompleta: hay errores transitorios');
  }
  clients.forEach(client => client.postMessage({ type: 'SYNC_COMPLETE' }));
}

// ── Raw IndexedDB Helpers (to interact with Dexie DB) ────────────────────

function openIDB() {
  return new Promise((resolve, reject) => {
    // Al omitir la versión, se abre la versión actual creada por Dexie (ej. v4)
    const request = indexedDB.open('ClinicSignDB');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

function getAllPendingMutations(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pendingMutations', 'readonly');
    const store = tx.objectStore('pendingMutations');
    const request = store.getAll();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

function deleteMutation(db, localId) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pendingMutations', 'readwrite');
    const store = tx.objectStore('pendingMutations');
    const request = store.delete(localId);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve();
  });
}

/** T-07.5: vacía la cola de firmas y los conflictos (tablet bloqueada). */
function wipeQueue(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['conflictMutations', 'pendingMutations'], 'readwrite');
    tx.objectStore('pendingMutations').clear();
    tx.objectStore('conflictMutations').clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/**
 * Aparta una firma rechazada (4xx) a conflictos y la quita de la cola, en UNA transacción: o pasan las dos cosas
 * o ninguna (antes eran dos transacciones y un corte entre ambas la duplicaba o la perdía).
 * Del conflicto solo se guarda lo necesario para avisar (documento, motivo, fechas): una firma rechazada no se
 * puede reenviar, así que no se conservan sus imágenes, los datos de los firmantes ni los tokens (SEC-5).
 */
function moveToConflict(db, mutation, errorMsg) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['conflictMutations', 'pendingMutations'], 'readwrite');
    tx.objectStore('conflictMutations').add({
      documentId: mutation.documentId,
      type: mutation.type,
      payload: '',
      createdAt: mutation.createdAt,
      retries: mutation.retries,
      tenantId: mutation.tenantId,
      operatorId: mutation.operatorId,
      error: String(errorMsg).slice(0, 500),
      conflictAt: new Date().toISOString(),
    });
    tx.objectStore('pendingMutations').delete(mutation.localId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
