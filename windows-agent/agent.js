// Configuración escrita por el instalador (.env junto al ejecutable). Debe cargarse antes de leer process.env.
require('./env-file').loadEnvFile();

// Cola de impresión sobre bioPDF (lo invoca el MSI; ADR-0015). Sale con 3 si bioPDF no está instalado.
if (process.argv.includes('--configure-printer')) {
  require('./printer-setup').main(process.argv).then((code) => process.exit(code), (error) => {
    console.error(`❌ No se pudo configurar la impresora: ${error.message}`);
    process.exit(1);
  });
  return;
}

const chokidar = require('chokidar');
const axios = require('axios');
const FormData = require('form-data');
const fs = require('fs');
const path = require('path');
const os = require('os');

const crypto = require('crypto');
const winston = require('winston');
const {
  classifyUploadError, retryAfterMs, uniqueDestination, httpsAgentFor, uploadUrl, requiredTenantId,
  maxPdfBytes, inspectPdfFile, idempotencyKey, PersistentQueue,
} = require('./agent-lib');
const DailyRotateFile = require('winston-daily-rotate-file');

const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.Console(),
    new DailyRotateFile({
      filename: path.join(process.cwd(), 'agent-%DATE%.log'),
      datePattern: 'YYYY-MM-DD',
      maxSize: '10m',
      maxFiles: '3d'
    })
  ]
});

function hashFilename(filename) {
  if (!filename) return '';
  return crypto.createHash('sha256').update(filename).digest('hex').substring(0, 16) + '.pdf';
}

function logError(msg, error = null) {
  logger.error(msg, { error: error ? (error.stack || error.message) : null });
}


// ── Configuración ─────────────────────────────────────────────────────────

const ORIGIN_PC = os.hostname();
const VERSION = require('./package.json').version;

// ADR-0018: el agente se autentica con la clave del agente de SU departamento (panel IT > Integraciones), sobre HTTPS.
// LOCAL_AGENT_SECRET se acepta por compatibilidad.
const API_UPLOAD_URL = uploadUrl(process.env);
let TENANT_ID = process.env.TENANT_ID;
const AGENT_KEY = process.env.AGENT_KEY || process.env.LOCAL_AGENT_SECRET;
if (!AGENT_KEY) {
  // Sin clave el servidor responde 401 a cada subida: antes el agente seguía en un bucle de errores
  console.error('❌ ERROR FATAL: falta AGENT_KEY (clave del agente que genera IT en Configuración → Integraciones).');
  process.exit(1);
}
// Tiempo máximo de cada subida (PDF de hasta 20 MB). Antes eran 10 s: con redes lentas la subida se cortaba
// después de que el servidor ya hubiera creado el documento y el reintento lo duplicaba (AUDITORIA INT-9)
const UPLOAD_TIMEOUT_MS = Number(process.env.UPLOAD_TIMEOUT_MS) > 0 ? Number(process.env.UPLOAD_TIMEOUT_MS) : 120000;
// INT-8: CA del hospital (o del certificado autofirmado del servidor) para las conexiones HTTPS
try {
  const httpsAgent = httpsAgentFor(process.env.AGENT_CA_FILE);
  if (httpsAgent) axios.defaults.httpsAgent = httpsAgent;
} catch (caError) {
  console.error(`❌ ERROR FATAL: ${caError.message}`);
  process.exit(1);
}

// Departamento del agente: lo escribe el instalador en el .env (sin TENANT_ID no se puede subir nada).
// El modo standalone, que lo resolvía pidiendo el departamento por defecto al backend, se retiró con PD-02.
function initAgent() {
  try {
    TENANT_ID = requiredTenantId(process.env);
  } catch (error) {
    console.error(`❌ ERROR FATAL: ${error.message}`);
    process.exit(1);
  }
}

/** Cabeceras de autenticación de una subida: departamento y clave del agente. */
function authHeaders() {
  return { 'X-Tenant-Id': TENANT_ID, 'X-Local-Agent-Token': AGENT_KEY, 'X-Agent-Version': VERSION };
}

// Carpeta que vigila el agente: SPOOL_DIR (el MSI la fija en C:\ProgramData\ClinicalPrintSign\spool\<departamento>) o,
// por compatibilidad, spooler-mock junto al directorio de trabajo.
const SPOOLER_DIR = process.env.SPOOL_DIR || path.join(process.cwd(), 'spooler-mock');
const PROCESSED_DIR = path.join(SPOOLER_DIR, 'procesados');
const ERRORES_DIR = path.join(SPOOLER_DIR, 'errores');

// Tiempo de espera para asegurar que el archivo terminó de escribirse en disco
const SETTLE_DELAY_MS = 2000;
// Intervalo para reintentar archivos atascados (ej. por error de red previo)
const RETRY_INTERVAL_MS = 30000;

// Set para evitar procesar el mismo archivo múltiples veces simultáneamente
const processingFiles = new Set();

// Errores 5xx/red: tras este número de intentos el archivo pasa a "errores"
const MAX_SERVER_ERROR_ATTEMPTS = 10;
// Cola local persistente (T-05.3a): intentos fallidos y «no reintentar antes de» (Retry-After) sobreviven a un reinicio
const QUEUE = new PersistentQueue(path.join(SPOOLER_DIR, '.cola.json'));
const MAX_BYTES = maxPdfBytes(process.env);

// INT-9: archivos que el servidor YA aceptó pero que no se pudieron mover a "procesados" (antivirus, bloqueo).
// Se recuerdan en disco para no volver a subirlos (lo que duplicaba el documento): solo se reintenta moverlos.
const UPLOADED_MARKERS = path.join(SPOOLER_DIR, '.subidos.json');
const fileKey = (filename, stats) => `${filename}|${stats.size}|${stats.mtimeMs}`;
function readMarkers() {
  try { return new Set(JSON.parse(fs.readFileSync(UPLOADED_MARKERS, 'utf8'))); } catch { return new Set(); }
}
function writeMarkers(markers) {
  try { fs.writeFileSync(UPLOADED_MARKERS, JSON.stringify([...markers])); } catch (e) { logError('No se pudo guardar el registro de subidas', e); }
}

function quarantineFile(filePath, filename, reason, key) {
  try {
    fs.renameSync(filePath, uniqueDestination(ERRORES_DIR, filename));
    if (key) QUEUE.delete(key);
    logger.warn(`[!] ${hashFilename(filename)} movido a errores: ${reason}.`);
  } catch (moveError) {
    logError(`No se pudo mover ${hashFilename(filename)} a errores`, moveError);
  }
}

/** Mueve un archivo ya subido a "procesados" (sin pisar otro con el mismo nombre) y olvida su marca. */
function moveToProcessed(filePath, filename, markers, key) {
  try {
    fs.renameSync(filePath, uniqueDestination(PROCESSED_DIR, filename));
    markers.delete(key);
    writeMarkers(markers);
    logger.info(`[✔] Éxito: ${hashFilename(filename)} enviado y movido a procesados.`);
  } catch (moveError) {
    // Se reintentará en el próximo barrido SIN volver a subirlo (la marca sigue en .subidos.json)
    logError(`${hashFilename(filename)} ya está en el servidor, pero no se pudo mover a procesados`, moveError);
  }
}

// ── Inicialización de directorios ─────────────────────────────────────────

if (!fs.existsSync(SPOOLER_DIR)) {
  fs.mkdirSync(SPOOLER_DIR, { recursive: true });
}
if (!fs.existsSync(PROCESSED_DIR)) {
  fs.mkdirSync(PROCESSED_DIR, { recursive: true });
}
if (!fs.existsSync(ERRORES_DIR)) {
  fs.mkdirSync(ERRORES_DIR, { recursive: true });
}

// ── Lógica de Subida ──────────────────────────────────────────────────────

async function processFile(filePath) {
  const filename = path.basename(filePath);

  // Evitar procesar archivos de la carpeta "procesados" u otros subdirectorios
  if (path.dirname(filePath) !== SPOOLER_DIR) return;

  if (processingFiles.has(filePath)) return;
  processingFiles.add(filePath);

  const hashedFilename = hashFilename(filename);
  // Estado del archivo al detectarlo: si cambia durante la espera, el spooler aún está escribiendo
  let detected = null;
  try { detected = fs.statSync(filePath); } catch { /* desapareció */ }
  logger.info(`[+] Detectado nuevo archivo: ${hashedFilename}. Esperando ${SETTLE_DELAY_MS}ms para lectura segura...`);

  setTimeout(async () => {
    let key = null;
    try {
      // Verificar si el archivo aún existe y se puede leer
      if (!detected || !fs.existsSync(filePath)) return;

      // Validar extensión
      if (path.extname(filename).toLowerCase() !== '.pdf') {
        quarantineFile(filePath, filename, 'no es un PDF');
        return;
      }

      const stats = fs.statSync(filePath);
      // Tamaño y fecha estables durante la espera; si no, se deja para el siguiente barrido
      if (stats.size !== detected.size || stats.mtimeMs !== detected.mtimeMs) {
        logger.info(`[~] ${hashedFilename} sigue cambiando. Se reintenta en el próximo ciclo.`);
        return;
      }

      key = fileKey(filename, stats);
      if (QUEUE.get(key).notBefore > Date.now()) return;

      // Ya subido en un intento anterior (falló al moverlo): solo se mueve, no se vuelve a subir
      const markers = readMarkers();
      if (markers.has(key)) {
        moveToProcessed(filePath, filename, markers, key);
        return;
      }

      // Apertura de lectura/escritura (falla con EBUSY/EPERM si el spooler lo retiene), tamaño máximo,
      // cabecera %PDF- y SHA-256, todo con el mismo descriptor
      let info;
      try {
        info = await inspectPdfFile(filePath, MAX_BYTES);
      } catch (lockError) {
        if (lockError.code === 'EBUSY' || lockError.code === 'EPERM') {
          logger.info(`[~] Archivo ${hashedFilename} bloqueado por otro proceso. Reintentando en próximo ciclo.`);
          return;
        }
        throw lockError;
      }
      if (!info.ok) {
        quarantineFile(filePath, filename, info.reason, key);
        return;
      }

      logger.info(`[~] Subiendo ${hashedFilename} al backend...`);

      const form = new FormData();
      form.append('pdf', fs.createReadStream(filePath));
      form.append('filename', filename); // Enviamos el original al backend (seguro)
      form.append('originPc', ORIGIN_PC);
      form.append('sha256', info.sha256);

      const response = await axios.post(API_UPLOAD_URL, form, {
        headers: {
          ...form.getHeaders(),
          ...authHeaders(),
          'Idempotency-Key': idempotencyKey(info.sha256),
        },
        timeout: UPLOAD_TIMEOUT_MS,
        maxBodyLength: Infinity,
      });

      if (response.status === 201 || response.status === 200) {
        // Primero se apunta que ya está subido: si mover el archivo falla, no se vuelve a subir (INT-9)
        markers.add(key);
        writeMarkers(markers);
        QUEUE.delete(key);
        moveToProcessed(filePath, filename, markers, key);
      }

    } catch (error) {
      const status = error.response ? error.response.status : undefined;
      const action = classifyUploadError(status);
      const retryHeader = error.response && error.response.headers && error.response.headers['retry-after'];
      const wait = retryAfterMs(retryHeader);
      if (action === 'duplicate') {
        logger.info(`[=] ${hashedFilename} ya estaba en el servidor (duplicado): se mueve a procesados.`);
        const markers = readMarkers();
        markers.add(key);
        writeMarkers(markers);
        QUEUE.delete(key);
        moveToProcessed(filePath, filename, markers, key);
      } else if (action === 'reject') {
        logError(`El servidor rechaza ${hashedFilename}: ${status}`, error);
        quarantineFile(filePath, filename, `rechazado por el servidor (${status})`, key);
      } else if (action === 'wait') {
        // Credenciales del agente o demasiadas peticiones: no es culpa del archivo, se reintenta sin límite
        if (wait && key) QUEUE.set(key, { notBefore: Date.now() + wait });
        logger.warn(status === 401 || status === 403
          ? `[!] ${hashedFilename}: el servidor deniega al agente (${status}). Revisa AGENT_KEY (clave del agente generada por IT) y TENANT_ID.`
          : `[!] ${hashedFilename}: el servidor pide esperar (${status}); se reintenta${wait ? ` en ${Math.round(wait / 1000)} s` : ' más tarde'}.`);
      } else if (error.response) {
        logError(`Error del servidor al subir ${hashedFilename}: ${status}`, error);
        const attempts = QUEUE.get(key).attempts + 1;
        QUEUE.set(key, { attempts, notBefore: wait ? Date.now() + wait : 0 });
        if (attempts >= MAX_SERVER_ERROR_ATTEMPTS) {
          quarantineFile(filePath, filename, `${attempts} intentos fallidos (último error ${status})`, key);
        }
      } else if (error.request) {
        logger.warn(`[!] Error de red o tiempo agotado. ${hashedFilename} se reintentará (modo sin conexión).`);
      } else {
        logError(`Error inesperado procesando ${hashedFilename}`, error);
      }
    } finally {
      processingFiles.delete(filePath);
    }
  }, SETTLE_DELAY_MS);
}

function startAgent() {
  console.log(`\n======================================================`);
  console.log(`🩺 Agente de Ingesta Clínica iniciado`);
  console.log(`💻 Equipo de origen (OriginPC): ${ORIGIN_PC}`);
  console.log(`📁 Directorio monitorizado: ${SPOOLER_DIR}`);
  console.log(`======================================================\n`);

  // ── Observador (Chokidar) ─────────────────────────────────────────────────

  const watcher = chokidar.watch(SPOOLER_DIR, {
    ignored: /(^|[\/\\])\..|procesados|errores/, // Ignorar archivos ocultos y carpetas
    persistent: true,
    depth: 0, // Solo mirar en la raíz del spooler
    awaitWriteFinish: {
      stabilityThreshold: 1000,
      pollInterval: 100
    }
  });

  watcher.on('add', (filePath) => {
    processFile(filePath);
  });
  // Sin esto, un error del vigilante (carpeta borrada, permisos) terminaba el proceso sin dejar rastro en el log
  watcher.on('error', (watchError) => logError('Error vigilando la carpeta de impresión', watchError));

  // ── Barrido de Reintentos (Sweep) ─────────────────────────────────────────

  // Periódicamente revisa si hay PDFs que se quedaron en la carpeta por fallos de red
  setInterval(() => {
    fs.readdir(SPOOLER_DIR, (err, files) => {
      if (err) {
        console.error(`[Sweep] Error leyendo directorio: ${err.message}`);
        return;
      }
      
      const pendingPdfs = files.filter(f => path.extname(f).toLowerCase() === '.pdf');
      
      if (pendingPdfs.length > 0) {
        const availablePdfs = pendingPdfs.filter(f => !processingFiles.has(path.join(SPOOLER_DIR, f)));
        if (availablePdfs.length > 0) {
          console.log(`[Sweep] Intentando procesar ${availablePdfs.length} archivo(s) pendiente(s) en la cola offline...`);
          availablePdfs.forEach(file => {
            processFile(path.join(SPOOLER_DIR, file));
          });
        }
      }
    });
  }, RETRY_INTERVAL_MS);
}

// ── Ejecución Principal ──
initAgent();
startAgent();
