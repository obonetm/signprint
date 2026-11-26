// ============================================================================
// Service Worker — Clinical Print & Sign (PWA Offline-First)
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
    event.waitUntil(syncSignatures());
  } else if (event.tag === 'sync-telemetry') {
    console.log('[SW] Sincronización en segundo plano iniciada para telemetría');
    event.waitUntil(syncTelemetry());
  }
});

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
    if (mutation.authToken) headers['Authorization'] = `Bearer ${mutation.authToken}`;
    // H-2: la firma exige el token de dispositivo de la tablet que reclamó el documento
    if (mutation.deviceToken) headers['X-Device-Token'] = mutation.deviceToken;

    let response;
    try {
      response = await fetch(`/api/documents/${mutation.documentId}/sign`, {
        method: 'POST',
        headers,
        body: mutation.payload,
      });
    } catch (err) {
      // Sin red: el resto fallará igual, se corta y se reintenta después
      console.error(`[SW] Sin conexión sincronizando doc ${mutation.documentId}:`, err);
      retryable++;
      break;
    }

    if (response.ok) {
      console.log(`[SW] Firma sincronizada con éxito para doc: ${mutation.documentId}`);
      await deleteMutation(db, mutation.localId);
    } else if (response.status === 401 || response.status === 403) {
      console.warn(`[SW] Sesión no válida (${response.status}) para doc ${mutation.documentId}. Se conserva la firma.`);
      authRequired++;
    } else if (response.status >= 400 && response.status < 500) {
      // 409 (conflicto OCC) y otros 4xx: reintentar no lo arregla, se aparta para revisión
      const errorData = await response.json().catch(() => ({}));
      console.warn(`[SW] Rechazada (${response.status}) para doc ${mutation.documentId}. Moviendo a conflictos.`);
      await moveToConflict(db, mutation, errorData.error || `Rechazada por el servidor (${response.status})`);
      await deleteMutation(db, mutation.localId);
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

const TELEMETRY_BATCH = 100; // máximo que acepta el servidor por envío (M3)

async function syncTelemetry() {
  const db = await openIDB();
  const logs = await getAllOfflineLogs(db);

  if (logs.length === 0) {
    return;
  }

  console.log(`[SW] Sincronizando ${logs.length} logs de telemetría...`);

  // Cada log se envía con las credenciales con que se guardó (el SW no puede leer localStorage)
  const groups = new Map();
  for (const log of logs) {
    const key = [log.tenantId, log.deviceToken, log.authToken].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(log);
  }

  let retryable = false;
  for (const group of groups.values()) {
    const { tenantId, deviceToken, authToken } = group[0];
    if (!tenantId || (!deviceToken && !authToken)) {
      // Sin credenciales el servidor lo rechazaría siempre: se descarta
      await deleteOfflineLogs(db, group.map(l => l.id));
      continue;
    }
    const headers = { 'Content-Type': 'application/json', 'X-Tenant-Id': tenantId };
    if (deviceToken) headers['X-Device-Token'] = deviceToken;
    if (authToken) headers['Authorization'] = `Bearer ${authToken}`;

    for (let i = 0; i < group.length; i += TELEMETRY_BATCH) {
      const batch = group.slice(i, i + TELEMETRY_BATCH);
      // Solo los campos que registra el servidor; los tokens van en cabeceras
      const body = batch.map(({ level, message, context, timestamp, deviceId }) => ({ level, message, context, timestamp, deviceId }));
      let response;
      try {
        response = await fetch('/api/telemetry', { method: 'POST', headers, body: JSON.stringify(body) });
      } catch (err) {
        console.error(`[SW] Falla de red al sincronizar telemetría:`, err);
        throw err;
      }
      if (response.status >= 500 || response.status === 429) {
        console.error(`[SW] Error del servidor (${response.status}) sincronizando telemetría.`);
        retryable = true;
        continue;
      }
      if (!response.ok) {
        // 401/413…: reintentar no lo arregla
        console.warn(`[SW] Telemetría rechazada (${response.status}); se descarta el lote.`);
      }
      await deleteOfflineLogs(db, batch.map(l => l.id));
    }
  }

  if (retryable) throw new Error('Server error during telemetry sync');
  console.log(`[SW] Telemetría sincronizada.`);
}

// ── Raw IndexedDB Helpers (to interact with Dexie DB) ────────────────────

function openIDB() {
  return new Promise((resolve, reject) => {
    // Al omitir la versión, se abre la versión actual creada por Dexie (ej. v4)
    const request = indexedDB.open('ClinicalPrintSignDB');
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

function moveToConflict(db, mutation, errorMsg) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('conflictMutations', 'readwrite');
    const store = tx.objectStore('conflictMutations');
    const conflictRecord = {
      ...mutation,
      error: errorMsg,
      conflictAt: new Date().toISOString()
    };
    // Quitamos localId para que se auto-incremente en la nueva tabla (o lo mantenemos)
    delete conflictRecord.localId;
    
    const request = store.add(conflictRecord);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve();
  });
}

function getAllOfflineLogs(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('offline_logs', 'readonly');
    const store = tx.objectStore('offline_logs');
    const request = store.getAll();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

function deleteOfflineLogs(db, ids) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('offline_logs', 'readwrite');
    const store = tx.objectStore('offline_logs');
    ids.forEach((id) => store.delete(id));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
