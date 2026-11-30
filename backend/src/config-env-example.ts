import fs from 'fs';
import path from 'path';
import { DEFAULTS, EXAMPLE_VALUES, envSchema, type EnvName } from './config-schema';

/**
 * T-00.7a: generador del `.env.example` de la raíz del repositorio a partir del esquema de configuración.
 *
 *   npm run gen:env-example             reescribe ../.env.example
 *   npm run gen:env-example -- --check  falla (código 1) si el archivo versionado no coincide con lo generado
 *
 * Los VALORES de las variables del backend salen de `DEFAULTS` y `EXAMPLE_VALUES` (config-schema.ts): no se escriben a
 * mano aquí. Los comentarios y el orden son de este archivo (`LAYOUT`). Las líneas literales son variables de
 * docker-compose.yml o del motor PDF, que no valida el backend: pasarán a su propio esquema con T-00.7b.
 * Un test (`t-00-7a-config.test.ts`) falla si el `.env.example` versionado no coincide con la salida de `renderEnvExample`
 * o si falta en `LAYOUT` alguna variable del esquema que deba documentarse.
 */

type LayoutItem = string | { variable: EnvName };

/** Variable del backend: su valor sale del esquema. */
const v = (variable: EnvName): LayoutItem => ({ variable });

/** Valor que se escribe en el ejemplo: el valor por defecto; si no tiene, el ejemplo declarado; si no, vacío. */
export function exampleValue(name: EnvName): string {
  if (name in DEFAULTS) return String(DEFAULTS[name as keyof typeof DEFAULTS]);
  return EXAMPLE_VALUES[name] ?? '';
}

/**
 * Variables del backend que NO van en `.env.example`, cada una con su motivo. Todas las demás del esquema deben
 * aparecer en `LAYOUT` (lo comprueba un test).
 */
export const NOT_IN_ENV_EXAMPLE: Readonly<Partial<Record<EnvName, string>>> = {
  NODE_ENV: 'la fija docker-compose.yml (production) o el entorno de desarrollo',
  PORT: 'la fija docker-compose.yml (el proxy espera el 3000)',
  PYTHON_ENGINE_URL: 'la fija docker-compose.yml (red interna entre contenedores)',
  IS_DOCKER: 'la fija docker-compose.yml',
  TRUST_PROXY: 'la fija docker-compose.yml (1 salto: el proxy nginx)',
  JWT_SECRET: 'secreto: se entrega como archivo (JWT_SECRET_FILE), nunca en el .env',
  SUPERADMIN_JWT_SECRET: 'secreto: se entrega como archivo (SUPERADMIN_JWT_SECRET_FILE)',
  CRYPTO_SECRET: 'secreto: se entrega como archivo (CRYPTO_SECRET_FILE)',
  ENGINE_API_KEY: 'secreto: se entrega como archivo (ENGINE_API_KEY_FILE)',
  LICENSE_CHECK_INTERVAL_MS: 'ajuste interno (por defecto cada 6 h)',
  LICENSE_PUBLIC_KEY_PATH: 'solo el job E2E del CI, fuera de producción',
  BIOMETRIC_KEYS_DIR: 'la fija docker-compose.yml (/app/secrets; el volumen es KEYS_VOLUME_PATH)',
  AGENT_DOWNLOADS_DIR: 'la fija el volumen de docker-compose.yml (/app/downloads)',
  AGENT_CA_KEY_FILE: 'la fija docker-compose.yml (secret agent_ca_key; lo crea setup-install.sh)',
  AGENT_CA_CERT_FILE: 'la fija docker-compose.yml (secret agent_ca_cert; lo crea setup-install.sh)',
  FIRST_RUN_TOKEN_FILE: 'la fija docker-compose.yml (secret first_run_token; lo crea setup-install.sh)',
  TLS_CERT_FILE: 'la fija docker-compose.yml (secret tls_cert; lo crea o copia setup-install.sh)',
  OFFLINE_QUEUE_KEY_FILE: 'la fija docker-compose.yml (secret offline_queue_key; lo crea setup-install.sh)',
  SEED_DEMO: 'solo desarrollo y E2E (npm run seed:demo)',
};

/** Contenido del `.env.example`, en orden. */
const LAYOUT: LayoutItem[] = [
  "# ==============================================================================",
  "# CONFIGURACIÓN DE DESPLIEGUE ON-PREMISE (PLANTILLA)",
  "# Renombra este archivo a \".env\" antes de ejecutar el setup.",
  "# ==============================================================================",
  "",
  "# ── 1. Puertos de Red ──",
  "# Puertos por los que la aplicación estará accesible en la red del hospital",
  "HTTP_PORT=80",
  "HTTPS_PORT=443",
  "",
  "# ── 2. Rutas Físicas de Almacenamiento (Volúmenes) ──",
  "# RUTA CRÍTICA: Aquí se guardarán los PDFs generados y firmados.",
  "# Se recomienda usar una ruta apuntando a una NAS montada o a un disco secundario con backup.",
  "# Ejemplo: /mnt/nas_hospital/clinicsign/pdfs",
  "UPLOADS_VOLUME_PATH=./volumes/uploads",
  "",
  "# Claves PÚBLICAS biométricas (la privada la guardan los custodios fuera del servidor: T-01.1).",
  "# No permite descifrar los vectores biométricos: eso solo lo hacen los custodios con tools/biometric-escrow.",
  "KEYS_VOLUME_PATH=./volumes/keys",
  "",
  "# Ruta para los certificados SSL que usará el proxy Nginx",
  "SSL_CERTS_PATH=./volumes/certs",
  "",
  "# Datos de PostgreSQL (PD-02): el directorio debe pertenecer al UID 70 (lo prepara setup-install.sh)",
  "PG_VOLUME_PATH=./volumes/pg",
  "# Repositorio de pgBackRest (T-02.5b): copias físicas y WAL archivado, cifrados, para recuperar a un instante.",
  "# UID 70, como PG_VOLUME_PATH. Mejor en otro disco o en la NAS: si se pierde el disco de la BD, se conserva.",
  "PGBACKREST_REPO_PATH=./volumes/pgbackrest",
  "# Copias completas de pgBackRest que se conservan (backup.sh hace una completa a la semana): 2 ≈ 1 o 2 semanas de PITR",
  "PGBACKREST_RETENTION_FULL=2",
  "",
  "# ── 3. Motor de Firmas (Python Engine) ──",
  "# Sello de tiempo (TSA). Requiere salida a Internet hacia la TSA; por defecto desactivado (red aislada),",
  "# igual que en docker-compose.yml y setup-install.sh",
  "ENABLE_TSA=false",
  "# ADR-0017: lo normal es configurar la TSA (con sus credenciales) en el panel de SuperAdmin, «Sello de tiempo»; estas",
  "# variables solo se usan si la pantalla no tiene ninguna. Sin TSA en ningún sitio se sella sin sello de tiempo (con aviso)",
  "# ADR-0002: dos TSA cualificadas eIDAS (principal y respaldo) en orden, separadas por comas. Obligatoria con ENABLE_TSA=true",
  "TSA_URLS=",
  "# Si ninguna TSA responde: strict (firmado y pendiente de sello, se reintenta: ADR-0010) o fallback (solo desarrollo y demo)",
  v('TSA_POLICY'),
  "# Nivel PAdES con TSA: B-LT (por defecto: sello de tiempo + validación en el PDF), B-LTA (además sello de archivo,",
  "# renovable) o B-T (solo sello de tiempo)",
  "PADES_LEVEL=B-LT",
  "# E5: descargar OCSP/CRL al sellar en B-LTA (requiere salida a los servicios de la CA) y raíces extra (PEM)",
  "PADES_ALLOW_FETCHING=true",
  "PADES_TRUST_ROOTS_FILE=",
  "# E5: días de antelación con que se renueva el sello de archivo antes de que caduque",
  v('PADES_RENEW_BEFORE_DAYS'),
  "# T-03.6: servidores NTP del hospital (host[:puerto], separados por comas; máx. 5) con los que el backend compara su",
  "# reloj (UDP 123 de salida). Vacío = comprobación no configurada. Y deriva máxima tolerada (ms) antes de avisar en /api/health/details",
  v('NTP_SERVERS'),
  v('NTP_MAX_DRIFT_MS'),
  "",
  "# El envío de documentos por correo está desactivado de momento (sin configuración SMTP).",
  "",
  "# ── 5. Seguridad de la Aplicación ──",
  "# Los secretos NO van en este archivo: ./setup-install.sh los genera como archivos en ./secrets",
  "# (jwt_secret, superadmin_jwt_secret, crypto_secret, engine_api_key, engine_cert_password) y Docker los monta en",
  "# /run/secrets, de modo que no aparecen en `docker inspect`. docker compose no arranca si falta alguno.",
  "#   - crypto_secret cifra las contraseñas de los certificados .p12: no lo cambies tras guardarlas.",
  "#   - engine_api_key es la clave compartida entre el backend y el motor PDF (cabecera X-Engine-Key).",
  "#   - Instalación anterior con secretos en el .env: ejecuta ./scripts/migrate-secrets.sh",
  "SECRETS_DIR=./secrets",
  "",
  "# Sellado de los PDF. Sin certificado el motor RECHAZA sellar (no devuelve PDF sin firma).",
  "# Opción A: certificado de la clínica en ENGINE_CERT_DIR (se monta en /app/cert) y su contraseña en el",
  "# secreto ./secrets/engine_cert_password (NO en este archivo).",
  "ENGINE_CERT_DIR=./volumes/engine-cert",
  "# ENGINE_CERT_FILE=/app/cert/clinica.p12",
  "# Opción B: cada departamento sube el suyo desde el panel de IT.",
  "# Opción C (SOLO PRUEBAS, sin validez legal): certificado autofirmado generado en memoria.",
  "ENGINE_DEV_CERT=false",
  "",
  "# URL pública del servidor, usada por el instalador del agente Windows (obligatoria en producción).",
  "# También es la base del QR de verificación que se imprime en cada página firmada (A6).",
  v('PUBLIC_BASE_URL'),
  "",
  "# Verificación de documentos (A6). Solo si /verificar se publica con OTRO nombre (p. ej. fuera de la red",
  "# del hospital con nginx-verify-public.conf.example): esa URL es la que irá en el QR. Vacío = PUBLIC_BASE_URL.",
  "# Los PDF ya firmados conservan el QR con el que se sellaron: decídalo antes de empezar a firmar.",
  v('VERIFY_BASE_URL'),
  "# Consultas de verificación por minuto y dirección IP",
  v('VERIFY_RATE_LIMIT_MAX'),
  "",
  "# D1: peticiones por minuto y clave de la API v1 (/api/v1, integración con el HIS)",
  v('API_V1_RATE_LIMIT_PER_MINUTE'),
  "# D2: hosts a los que se pueden enviar webhooks, separados por comas (admite *.dominio). Vacío = sin webhooks",
  v('WEBHOOK_ALLOWED_HOSTS'),
  "# D2: permitir webhooks por HTTP (solo en una red interna sin TLS)",
  v('WEBHOOK_ALLOW_HTTP'),
  "",
  "# E2: verificación en dos pasos (TOTP) obligatoria para IT y SuperAdmin (recomendado true en producción).",
  "# Con true, las cuentas sin TOTP solo pueden activarlo (Configuración → Seguridad y Firma).",
  v('ADMIN_2FA_REQUIRED'),
  "",
  "# F2: envío de la auditoría al SIEM por syslog (RFC 5424, JSON). Vacío = desactivado",
  v('SIEM_SYSLOG_HOST'),
  v('SIEM_SYSLOG_PORT'),
  "# udp | tcp",
  v('SIEM_SYSLOG_PROTOCOL'),
  "# Incluir la descripción del evento (puede contener nombres): false por defecto",
  v('SIEM_INCLUDE_DESCRIPTION'),
  "",
  "# Orígenes CORS adicionales, separados por comas (opcional; el propio host del proxy ya se permite)",
  v('ALLOWED_ORIGINS'),
  "",
  "# ── 6. Conservación, documentos y sesiones ──",
  "# Años de conservación antes de la purga RGPD (mínimo legal: 5, Ley 41/2002 art. 17.1)",
  v('RETENTION_YEARS'),
  "# Zona horaria de las fechas que se escriben en los PDF",
  v('DISPLAY_TIMEZONE'),
  "# Minutos tras los que se libera un documento abierto en una tablet y abandonado",
  v('LOCK_TIMEOUT_MINUTES'),
  "# T-05.3b: minutos en que el mismo PDF (hash) del mismo agente, con Idempotency-Key, se rechaza como duplicado (409)",
  v('UPLOAD_DUPLICATE_WINDOW_MINUTES'),
  "# ADR-0016: horas máximas entre el inicio de sesión con que se firmó sin conexión y la llegada de la firma al servidor",
  v('OFFLINE_SIGNATURE_MAX_HOURS'),
  "# T-07.2: firmas que una tablet puede guardar sin conexión; con la cola llena no deja firmar hasta volver la red",
  v('OFFLINE_QUEUE_MAX_SIGNATURES'),
  "# T-05.2b: fecha (AAAA-MM-DD) hasta la que el agente puede seguir usando la AGENT_KEY por departamento; después solo",
  "# vale el certificado de cliente (mTLS). Vacío = sin límite (transición abierta)",
  v('AGENT_KEY_LEGACY_UNTIL'),
  "# Validez del token de dispositivo de las tablets (30d, 12h…)",
  v('DEVICE_TOKEN_TTL'),
  "# Análisis de los PDF entrantes: tiempo máximo (ms) y páginas leídas",
  v('PDF_TEXT_TIMEOUT_MS'),
  v('PDF_TEXT_MAX_PAGES'),
  "",
  "# ── 7. Límites de peticiones (por IP) ──",
  v('LOGIN_RATE_LIMIT_MAX'),
  v('SUPERADMIN_LOGIN_RATE_LIMIT_MAX'),
  v('TELEMETRY_RATE_LIMIT_MAX'),
  "",
  "# ── 8. Otros ──",
  "# Servidor CUPS del hospital para imprimir (host[:puerto]). Vacío = imprimir responde 503 con un aviso",
  v('CUPS_SERVER'),
  "# Nivel de log: fatal | error | warn | info | debug",
  v('LOG_LEVEL'),
  "# Nombre de la aplicación en los mensajes syslog al SIEM",
  v('SIEM_APP_NAME'),
  "# Horas durante las que se aceptan firmas offline cifradas con una clave biométrica sustituida",
  v('BIOMETRIC_KEY_GRACE_HOURS'),
  "",
  "# Credenciales iniciales (opcionales, para instalaciones automatizadas). Vacías = se eligen en https://<servidor>/setup",
  "# con el token de secrets/first_run_token; nunca se escriben en el log. Con SUPERADMIN_INITIAL_PASSWORD no hay /setup.",
  v('DEFAULT_TENANT_PASSWORD'),
  v('INITIAL_IT_PIN'),
  v('SUPERADMIN_USERNAME'),
  v('SUPERADMIN_INITIAL_PASSWORD'),
  "",
  "# ── 9. Alta disponibilidad (T-02.6; opcional) ──",
  "# Vacío = un solo backend (el piloto), todo en memoria. Para varias réplicas del backend: arranca el servicio redis con",
  "# `docker compose --profile ha up -d` y pon redis://redis:6379. Comparte eventos de Socket.io, límites de peticiones y",
  "# cerrojos de los trabajos programados. Ver docs/IT_DEPLOYMENT_GUIDE.md (Alta disponibilidad)",
  v('REDIS_URL'),
];

/** Texto completo del `.env.example` (termina en salto de línea). */
export function renderEnvExample(): string {
  const lines = LAYOUT.map(item => (typeof item === 'string' ? item : `${item.variable}=${exampleValue(item.variable)}`));
  return `${lines.join('\n')}\n`;
}

/** Variables del backend que aparecen en el ejemplo (para el test de cobertura del esquema). */
export const variablesInLayout = (): EnvName[] =>
  LAYOUT.flatMap(item => (typeof item === 'string' ? [] : [item.variable]));

export const ENV_EXAMPLE_PATH = path.resolve(__dirname, '../../.env.example');

if (require.main === module) {
  const generated = renderEnvExample();
  if (process.argv.includes('--check')) {
    const current = fs.existsSync(ENV_EXAMPLE_PATH) ? fs.readFileSync(ENV_EXAMPLE_PATH, 'utf8') : '';
    if (current !== generated) {
      process.stderr.write('.env.example no coincide con el esquema: ejecute `npm run gen:env-example` y suba el resultado.\n');
      process.exit(1);
    }
    process.stdout.write('.env.example está al día.\n');
  } else {
    fs.writeFileSync(ENV_EXAMPLE_PATH, generated);
    process.stdout.write(`Escrito ${ENV_EXAMPLE_PATH} (${Object.keys(envSchema.shape).length} variables en el esquema).\n`);
  }
}
