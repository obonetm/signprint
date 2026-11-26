# Plan de trabajo — Clinical Print Sign

Fecha: 2026-10-31 · Punto de partida: auditoría de seguridad con C1–C4, H1–H8, M1, M2 y M11 corregidos (217 tests jest, 67 pytest). Todo lo que sigue es lo pendiente.
Detalle de cada hallazgo en [SECURITY_AUDIT.md](SECURITY_AUDIT.md); operación y despliegue en [IT_DEPLOYMENT_GUIDE.md](IT_DEPLOYMENT_GUIDE.md).

## Decisiones tomadas (2026-10-31)
| Tema | Decisión | Efecto en el plan |
|---|---|---|
| Despliegue oficial | **Docker** | Standalone/`pkg`/Windows queda solo para demos: Q5 pasa a opcional, no se invierte en `start_poc_windows.bat`; Fase 0.2 (Docker) pasa a ser la prueba prioritaria |
| Envío de documentos por email | **Eliminado de momento** (commit `64d1366`, revertible) | M8 queda resuelto por eliminación; se quitan `nodemailer`, la ruta, la UI y la configuración SMTP; M10 ya no necesita el evento de correo. Si vuelve, retomar M8 con roles, destinos, límite y auditoría |
| Plazo de conservación (RGPD) | **5 años** desde la firma (2026-11-26; antes 4, decisión del DPO del 2026-11-01) | M9-b (borrado de ficheros en la purga) **bloqueada**; M9-a (nombres de archivo sin datos personales) **hecha** |
| Control de versiones | **Hecho**: repositorio git en `main`, `.gitignore` seguro (sin secretos, bases de datos, PDF de pacientes ni binarios), 2 commits | Q7 cerrada; Q6 (integración continua) es lo siguiente de esta línea |

**Esfuerzo:** S = media ronda de trabajo · M = una ronda · L = dos o tres rondas (una ronda = análisis + cambio + tests + verificación con servicios reales).
**Definición de hecho** (cada tarea): cambio + tests de regresión que fallan si se reintroduce el fallo + PoC repetida contra servidor real cuando aplique + informe y guía actualizados.
**Quién:** *Yo* = lo hago en el repositorio · *Tú* = requiere tu máquina, tus decisiones o tu infraestructura.

---

## Fase 0 — Probar lo que ya está hecho (antes de seguir construyendo)
Objetivo: descubrir cuanto antes qué falla fuera de mis simulaciones. Es lo que más riesgo acumula.

| # | Tarea | Criterio de aceptación | Quién | Esfuerzo |
|---|---|---|---|---|
| 0.1 | Prueba local con `start_poc_mac.sh` (borrar `.venv` 3.9, `prisma migrate deploy`, flujo IT → clave de agente → subir PDF → firmar como enfermero) | Documento firmado de punta a punta; PDF con sello; lista en tiempo real se actualiza | Tú (yo guío y corrijo lo que salga) | S |
| 0.2 | Construir y arrancar con Docker (`setup-install.sh` → `docker compose up -d --build` → `scripts/verify-containers.sh`) | Los 4 contenedores *healthy*; `verify-containers.sh` sin fallos; sin errores `Read-only file system` | Tú (logs → yo) | M |
| 0.3 | Ejecutar los E2E de Playwright con `SEED_DEMO=true` | 15 tests; corregir los que fallen por los cambios de seguridad | Tú ejecutas, yo arreglo | M |
| 0.4 | Probar en un navegador real: cifrado biométrico, cola offline (IndexedDB + Service Worker), firma con lápiz/táctil en una tablet | Firma online y offline sincronizada; sin errores de consola | Tú | S |
| 0.5 | Probar `install.bat` y el agente en un Windows real (con `PUBLIC_BASE_URL`, hash, `AGENT_KEY`) y `start_poc_windows.bat` | Agente instalado, sube un PDF y aparece en la cola | Tú | M |

**Despliegue oficial decidido: Docker.** Las pruebas 0.2 y 0.3 son las prioritarias; 0.5 (Windows) solo cubre el agente instalado en los PC clínicos.

---

## Fase 1 — Datos de pacientes (impacto alto, cambios pequeños)

| ID | Tarea | Qué incluye / criterio de aceptación | Depende de | Quién | Esfuerzo |
|---|---|---|---|---|---|
| ~~M4~~ | ~~`assignTemplate` valida la plantilla~~ | **Hecho** (2026-10-31): 404 si la plantilla no existe o es de otro departamento, sin error de clave foránea ni fuga de `schemaJson`; operador del token. Tests `m4-*` | — | — | — |
| ~~M3~~ | ~~Telemetría acotada~~ | **Hecho** (2026-10-31): `requireDeviceOrUser`, limitador por IP, máx. 100 entradas y 2 KB por entrada (413), solo campos conocidos en el log; logger y Service Worker envían tenant y tokens. Tests `m3-*` | — | — | — |
| ~~M10-base~~ | ~~Servicio de auditoría~~ | **Hecho** (2026-10-31): `audit()` en `services/audit.service.ts` (nunca lanza), `AuditLog.documentId` opcional (migración), eventos `LOGIN_OK/FAILED` (profesional y SuperAdmin), `DOCUMENT_DOWNLOADED`, `DOCUMENT_PRINTED`, `SETTING_CHANGED` (sin valor), `CERTIFICATE_UPLOADED`, `IMPERSONATION`; operador siempre del token; fin de `USER_FALLBACK`. Tests `m10-*` | — | — | — |
| ~~M8~~ | ~~Correo controlado~~ | **Resuelto por eliminación** de la función (decisión del 2026-10-31). Si se reactiva: email validado (Zod), roles restringidos, límite diario, evento de auditoría y SMTP sin hosts internos | — | — | — |

---

## Fase 2 — Superficie web y sesión

| ID | Tarea | Qué incluye / criterio de aceptación | Quién | Esfuerzo |
|---|---|---|---|---|
| ~~M6~~ | ~~Cabeceras de seguridad en nginx~~ | **Hecho** (2026-10-31): HSTS, CSP (pdf.js, `data:`/`blob:`, Socket.io), `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy`, `server_tokens off` en el proxy y en el contenedor del frontend; redirect con `HTTPS_PORT` vía plantilla nginx. **Pendiente (Tú):** `nginx -t` con Docker (0.2) y comprobar en navegador que la SPA, el visor PDF, la descarga en blob y Socket.io funcionan sin errores CSP en consola (0.4) | Yo (validación en navegador: Tú) | S |
| ~~M5-a~~ | ~~Service Worker sin datos sensibles~~ | **Hecho** (2026-10-31): `/api/` network-only, caché v3; al cerrar sesión se borran Cache Storage y la cola offline con su token (confirmación si hay firmas pendientes). Sin prueba manual en tablet | — | — |
| ~~M5-b~~ | ~~Sesión revocable~~ | **Hecho** (2026-10-31): `tokenVersion` en `User` (migración `session_token_version`), comprobado en `checkRole`, `requireDeviceOrUser` y sockets; `POST /api/users/logout`; cambiar el PIN invalida los tokens. Pendiente: `jti` en lista de bloqueo (no necesario con `tokenVersion`), cortar sockets ya abiertos al revocar, cookie `httpOnly`. Tests `m5-*` | — | — |
| ~~M7~~ | ~~Límites y aislamiento del análisis de PDF~~ | **Hecho** (2026-10-31): `multer` de plantillas a 20 MB; `pdf-parse` en un `worker_thread` con 256 MB, 10 páginas y 15 s (si se supera, documento sin metadatos y aviso en el log); JSON 1 MB salvo `/sign` (10 MB) | Yo | M |

---

## Fase 3 — Datos personales y cumplimiento (RGPD)

| ID | Tarea | Qué incluye / criterio de aceptación | Depende de | Quién | Esfuerzo |
|---|---|---|---|---|---|
| ~~M9-a~~ | ~~Nombres de archivo sin datos personales~~ | **Hecho** (2026-10-31): firmado como `<uuid>_firmado.pdf`; nombre legible solo en `Content-Disposition` al descargar; ruta fuera de la auditoría de firma; migración `bootstrap/rename-signed-pdfs.ts` al arrancar (idempotente, segura ante fallos, `--dry-run` manual; también limpia la ruta antigua en `AuditLog`). Tests `m9a-*` | — | — | — |
| ~~M9-b~~ | ~~Purga RGPD completa~~ | **Hecho** (2026-11-01): plazo del DPO = **4 años** desde la firma (desde la creación si no se firmó), configurable con `RETENTION_YEARS`; la purga diaria borra el PDF original y el firmado, anonimiza la BD, registra `DOCUMENT_PURGED` en la auditoría y es idempotente (`purgeExpiredDocuments` en `cron.service.ts`, tests `m9b-*`) | — | — | — |
| ~~M10-lectura~~ | ~~Consulta de auditoría~~ | **Hecho** (2026-10-31): `GET /api/audit` solo IT del propio departamento (filtros de fecha, evento, operador y documento; `pageSize` ≤ 100; orden por fecha desc), `/verify`, `/event-types` y `/export.csv` (auditado como `AUDIT_EXPORTED`); pestaña «Auditoría» en Configuración (`components/admin/AuditLogViewer.tsx`). La pantalla antigua `AuditLogList` (historial de documentos) no cambia. Tests `m10-audit-chain` | — | — | — |
| ~~M10-integridad~~ | ~~Registro a prueba de manipulación~~ | **Hecho** (2026-10-31): `chainSeq`/`prevHash`/`hash` (migración `audit_log_hash_chain`), toda escritura por `audit.service.ts` serializada por departamento, `verifyAuditChain` con el primer registro roto, sellado de los registros antiguos al arrancar con ancla `AUDIT_CHAIN_SEALED`. Pendiente (Tú): anotar periódicamente el último eslabón fuera del sistema para detectar también el truncado del final | — | — | — |

**Decisión tuya (legal):** plazo de conservación (hoy 5 años en el cron). Para historia clínica en España puede ser mayor; fija el plazo con el DPO antes de activar el borrado de ficheros.

---

## Fase 4 — Errores de lógica y fiabilidad

| ID | Tarea | Qué incluye / criterio de aceptación | Quién | Esfuerzo |
|---|---|---|---|---|
| ~~L1~~ | ~~Emparejamiento de quioscos~~ | **Hecho** (2026-10-31): `useDocuments` es el único origen de datos (se elimina el fetch y los listeners duplicados de `DocumentList`); la tablet abierta con `?kioskGroup=X` solo ve su grupo (consulta `deviceGroup` y eventos de socket filtrados por grupo; sin grupo ve todo el departamento; `?kioskGroup=` vacío la desempareja); el servidor valida `deviceGroup` (400 si es repetido o > 100 caracteres). Tests `l1-l4-*` | — | — |
| ~~L2~~ | ~~Sesión y errores en el frontend~~ | **Hecho** (2026-10-31): 403 no cierra sesión (M5-b); todos los `alert()` sustituidos por avisos no bloqueantes (`lib/notify.ts` + `<Toaster />`); sin `ENFERMERO-001` ni `UNKNOWN` por defecto: sin profesional identificado no se reclama ni se firma. Sin prueba manual en tablet | — | — |
| ~~L3~~ | ~~PIN coherente~~ | **Hecho** (2026-10-31): regla única `PIN_MIN_LENGTH`–`PIN_MAX_LENGTH` (4–8 dígitos, admite 4 y 6) en `backend/src/constants.ts`, aplicada en alta (ya sin PIN `1234` por defecto), cambio, login (400 `INVALID_PIN` sin contar intento) e `INITIAL_IT_PIN`; la UI usa la misma regla (`frontend-tablet/src/lib/pin.ts`) con botón Aceptar y envío automático al llegar al máximo. Fijar 4 o 6 queda pendiente de la decisión 5: basta cambiar las dos constantes. Un PIN antiguo no numérico deja de valer: IT debe restablecerlo. Tests `l3-*` | — | — |
| ~~L4~~ | ~~Tiempo real completo~~ | **Hecho** (2026-10-31): todos los eventos `document:*` llevan solo `{id, status, deviceGroup}` (`toDocumentEvent`), sin nombre de archivo, metadatos ni rutas; la lista quita sin recargar los documentos completados, cancelados o caducados, recarga (agrupando ráfagas) ante nuevos o liberados, y marca los bloqueados. Tests `l1-l4-*` | — | — |
| ~~L5~~ | ~~Cron robusto~~ | **Hecho** (2026-10-31): `expirePendingDocuments` procesa también los `MARKING_FOR_DELETION` huérfanos (antes se quedaban atascados si en la pasada no se marcaba ninguno nuevo); `releaseStaleLocks` (cada 5 min) devuelve a PENDING los PROCESSING con `lockedAt` más antiguo que `LOCK_TIMEOUT_MINUTES` (30 por defecto) o sin `lockedAt`, con OCC, auditoría `DOCUMENT_UNLOCKED` (`SYSTEM_CRON`), aviso en el log y evento de socket. Campo `Document.lockedAt` (migración `document_locked_at`) fijado al reclamar y limpiado al liberar, firmar o cancelar. Tests `l5-*` | — | — |
| L6 | Extracción de datos del paciente | Regex con límites de palabra y sin cruzar saltos de línea; coincidencia por contenido prioritaria sobre palabra clave del nombre; reglas deterministas; batería de PDF de ejemplo | Yo (necesito PDF reales anonimizados) | M |
| ~~L7~~ | ~~Firma resiliente~~ | **Hecho** (2026-11-01): `TSA_POLICY=strict\|fallback` (por defecto `fallback`) en motor (`engine_config.resolve_tsa_policy`, valor inválido aborta el arranque) y backend (`tsa.service.getTsaPolicy`, valor inválido = `strict`), que la envía en cada firma. Con TSA caída: `fallback` sella sin sello de tiempo, el motor lo indica en `X-Timestamp-Status: unavailable` y el backend añade `[SIN SELLO DE TIEMPO…]` a `DOCUMENT_SIGNED` y un evento `TSA_UNAVAILABLE` en la misma transacción encadenada; `strict` → 503 y el documento sigue en PROCESSING (el backend rechaza además un PDF sin sello si su política es `strict`). Otros errores nunca se enmascaran como fallo de la TSA. Caducidad: la subida guarda `notAfter` como ajuste interno `p12_not_after` (no escribible por `PUT /api/settings`), `GET /api/certificate` (IT) la expone y el panel la muestra con aviso; el cron diario (7:00) avisa en el log con < 30 días o caducado y la obtiene del motor para certificados antiguos. Tests `l7-*` (13) y `test_tsa_policy.py` (13, incluye TSA real inalcanzable). Sin probar contra una TSA real | — | — |
| ~~L8~~ | ~~Impresión~~ | **Hecho** (2026-11-01, sin prueba con impresora real): `CUPS_SERVER` en compose y `print.service` (`lp -h <servidor>`, validado contra inyección de argumentos); en Docker sin `CUPS_SERVER`, en Windows standalone sin él, o sin `lp` instalado → `AppError` 503 `PRINT_NOT_CONFIGURED` con mensaje claro. Documentado en `IT_DEPLOYMENT_GUIDE.md`. Windows standalone: imprimir desde el agente o apuntar `CUPS_SERVER` a un CUPS de la red. Tests `l8-l9-*`. Pendiente (Tú): prueba real con el CUPS del hospital | — | — |
| ~~L9~~ | ~~Pequeños~~ | **Hecho** (2026-11-01): `PUT /api/settings/tenant-profile` con `requireGlobalAdmin` (IT del departamento por defecto o SuperAdmin; el middleware ahora fija el operador para la auditoría y comprueba `tokenVersion`); `PUT /api/settings/:key` ya no admite el rol `admin`. La subida borra el PDF si fallan los datos (Zod), el formato o la inserción en BD. E2E `admin-dashboard` reescrito contra la API y la UI actuales (compila y se lista; no ejecutado contra servidor). Tests `l8-l9-*` | — | — |

---

## Fase 5 — Endurecimiento restante

| ID | Tarea | Quién | Esfuerzo |
|---|---|---|---|
| ~~H-1~~ | **Hecho** (2026-11-01): `mustChangeSecret` en `User`, `Tenant` y `SuperAdmin` (migración `20261101090000_must_change_secret`); se activa con las credenciales iniciales y con las altas/restablecimientos hechos por otro; 403 `MUST_CHANGE_SECRET` salvo cambio y logout (API, administración global, impersonación y socket); pantalla de cambio obligatorio en la tablet | Yo | M |
| ~~H-2~~ | **Hecho**: el token de dispositivo lleva la identidad de la tablet (`tid`, generada por el servidor); `claim` la guarda y `/sign` exige el token de esa misma tablet | Yo | S |
| ~~B1~~ | **Hecho**: público `{status}` (200/207/503); detalle en `/api/health/details` solo para IT | Yo | S |
| ~~B2~~ | **Hecho**: comprobación cada 6 h; si deja de valer, solo lectura (503 `LICENSE_READ_ONLY`) sin detener el servidor | Yo | S |
| ~~B3~~ | **Hecho**: standalone sin `origin: true` (CORS y Socket.io): `ALLOWED_ORIGINS` + red local privada; mismo host compara el puerto si el `Host` lo trae | Yo | S |
| B5 | **Hecho (parte de código)**: umask 077 en el backend, clave biométrica y PDF en 0600/0700, `secrets/` en 0600/0640 por contenedor, aviso de `.env.bak.*` y `.env`/`license.key` legibles. **Pendiente (tú)**: regenerar secretos antiguos y `chmod` de los volúmenes de instalaciones previas | Yo / Tú | S |
| ~~B6~~ | **Hecho** (2026-11-01): `backend/src/lib/logger.ts` (pino) en lugar de todos los `console.*` de `src/` (el seed sigue mostrando las credenciales iniciales). Redacción por clave (contraseñas, PIN, tokens, `authorization`, `x-device-token`, `encryptedVector`, metadatos del paciente) y por patrón (DNI/NIE, NHC, cadena de metadatos, rutas de `uploads/`, `Bearer`) antes de serializar; `requestId` en cada línea de una petición (`AsyncLocalStorage`); `LOG_LEVEL` (también en compose); JSON en producción, legible en desarrollo, silencioso en tests. Motor Python: `engine_logging.py` con el mismo filtro y sin nombre de archivo ni texto estampado en el log. Tests `b6-logger` y `test_logging.py`; los tests que espiaban `console.*` espían el logger | Yo | M |

---

## Fase 6 — Calidad y mantenimiento

| ID | Tarea | Criterio | Quién | Esfuerzo |
|---|---|---|---|---|
| ~~Q1~~ | ~~Lint y tests del frontend~~ | **Hecho** (2026-11-01): ESLint 9 (flat config, typescript-eslint; en el frontend también `react-hooks`) con `npm run lint` en `backend/` y `frontend-tablet/`. Lo que fallaba en masa (`no-explicit-any`, variables sin usar, `require`) queda como aviso (≈105 en backend, 39 en frontend) para limpiarlo en Q2; corregidos los errores reales (ternarias como sentencia en `rename-signed-pdfs.ts`, BOM literal en el CSV de auditoría, escapes inútiles, `cacheFirst` sin uso en `sw.js`). Sin violaciones de reglas de hooks. Vitest + Testing Library (`npm test`, 32 tests): regla del PIN, avisos (`notify`), cifrado biométrico (ida y vuelta con RSA-OAEP/AES-GCM, caché offline), interceptor de `api.ts` (401 cierra sesión, 403 y 401 en login no) y filtrado por grupo de `useDocuments`. Pendiente: tests de componentes (login, firma) | — | — |
| ~~Q2~~ | ~~Tipado~~ | **Hecho** (2026-11-01): `DOCUMENT_STATUS`, `ROLES`, `USER_ROLES`, `SIGNER_ROLES` en `backend/src/constants.ts` y su espejo en `frontend-tablet/src/types/index.ts` (test `q2-constants` comprueba que coinciden); fuera el rol `admin` de `device.routes`, `useAuth` y `Settings`. Backend: claims de JWT con guardas (`types/auth.ts`), `req.currentUser: CurrentUser`, `unknown` + validación en JSON externos y errores (`utils/unknown.ts`), `Prisma.*Input`. Frontend: `apiErrorMessage`, tipos de plantilla/departamento/elementos de firma y un único `API_BASE`. ESLint: `no-explicit-any` (y `no-unused-vars`, `no-require-imports` en el backend) pasan a **error**; avisos 120 → 32 en el backend (todos en tests, donde siguen como aviso) y 39 → 0 en el frontend. Nuevo `npm run typecheck:tests` (también en CI): `tsc` no comprobaba los tests | — | — |
| ~~Q3~~ | ~~Código muerto~~ | **Hecho** (2026-11-01): eliminados el aplanado con pdf-lib de `pdf-engine.service.ts` (lo hace el motor Python; el tipo `SignatureElement` pasa a `src/types/signature.ts` y el archivo queda como reexportación de una línea hasta que `signature.service.ts` importe del nuevo sitio), `generate_cert.py`, las dependencias sin uso `@pdf-lib/fontkit`, `form-data`, `node-fetch` (Node 20 trae `fetch`/`FormData`), `uuid` y los `@types` obsoletos (`form-data`, `uuid`, `pino`, `pino-http`, `dotenv`, `express-rate-limit`, `helmet`); `pdf-lib` pasa a devDependency (solo lo usa un test). `certificado_dev.p12` ya no estaba en el repositorio (lo excluye `.gitignore`); si queda en algún servidor, borrarlo. Pendiente: unificar duplicados de Python y borrar el reexportador | — | — |
| Q4 | Documentación: README al día (un único camino de despliegue), diagramas de arquitectura, runbook de incidencias, política de copias y restauración | Instalación nueva siguiendo solo el README. **README hecho** (2026-11-01): qué es, diagrama de arquitectura, arranque con Docker y en desarrollo, tests y enlaces a `docs/`. Pendiente: runbook de incidencias y política de copias/restauración (con P5) | Yo | M |
| ~~Q5~~ | ~~`pkg` → `@yao-pkg/pkg`~~ | **Hecho** (2026-11-01) en `windows-agent/` y `backend/`: targets `node20`, sin bytecode (permite generar el `.exe` x64 desde un Mac ARM). El agente genera `bin/windows-agent.exe` y, empaquetado para macOS, arranca y valida su configuración; el `.exe` del backend se genera (avisos de `pdfjs-dist` por ESM). Desaparece el aviso de `npm audit` de `pkg`. **Pendiente (Tú):** arrancar ambos `.exe` en Windows | Yo / Tú | M |
| ~~Q6~~ | ~~Integración continua~~ | **Hecho** (2026-11-01): `.github/workflows/ci.yml` en cada push/PR: backend (`tsc`, lint, jest, `npm audit --omit=dev`), frontend (`tsc`, lint, Vitest, build, `npm audit --omit=dev`) y motor (pytest con Python 3.11 sin `tests/integration`, `pip-audit`); E2E de Playwright en un job manual (`workflow_dispatch`) que levanta motor y backend standalone con `SEED_DEMO=true` y secretos efímeros. Validado con action-validator; **sin ejecutar en GitHub** (el repositorio no tiene remoto). Pendiente: validación del compose (`docker compose config`) | — | — |
| ~~Q7~~ | ~~Control de versiones~~ | **Hecho** (2026-10-31): repositorio en `main` con `.gitignore` verificado. Convención recomendada: una rama por tarea (`fix/m4-plantilla`, `feat/auditoria`…) y un commit por tarea con sus tests | — | — | — |

---

## Fase 7 — Puesta en producción (checklist)

| # | Tarea | Quién |
|---|---|---|
| P1 | Servidor con firewall según la guía (entrada 443 desde la LAN; salida solo a la TSA) | Tú |
| P2 | `setup-install.sh` (o `migrate-secrets.sh` si ya hay datos); definir `PUBLIC_BASE_URL`; guardar las credenciales iniciales mostradas en el log | Tú |
| P3 | Certificado de sellado: cargar el de cada departamento (o el de la clínica en `volumes/engine-cert`); **anotar las fechas de caducidad** | Tú |
| P4 | Firmar el `.exe` del agente con Authenticode, publicarlo y reinstalar los agentes con su `AGENT_KEY` | Tú |
| P5 | Copias de seguridad probadas: `volumes/` (BD y PDF), **`secrets/`** y **`volumes/keys`** por separado de la BD; ensayo de restauración | Tú |
| P6 | Monitorización: `/api/health`, healthchecks de Docker, alerta por espacio en disco, caducidad de licencia y certificados | Tú (yo preparo los scripts) |
| P7 | Auditoría final: repetir las PoC del informe, `npm audit` y `pip-audit` limpios, prueba de penetración externa si el presupuesto lo permite | Yo + terceros |

---

## Orden recomendado y calendario orientativo

1. **Fase 0** (en paralelo con lo siguiente: tú pruebas mientras yo avanzo) → 1–2 semanas de calendario por la dependencia de tu entorno.
2. **Fase 1** → 3 rondas. Se puede publicar un parche de seguridad intermedio aquí.
3. **Fase 2** → 4 rondas.
4. **Fase 3** → 4 rondas; **no** activar el borrado de ficheros hasta cerrar la decisión legal.
5. **Fase 4** → 8–9 rondas; L1–L3 y L5 primero (afectan al uso diario en planta).
6. **Fases 5 y 6** → 9–10 rondas, intercalables; Q6 (integración continua) conviene adelantarlo: protege todo lo demás.
7. **Fase 7** → cuando 0–3 estén cerradas.

Total aproximado: **28–33 rondas** de trabajo mías (descontados M8 y Q7), más tu tiempo en pruebas y decisiones.

## Decisiones que necesito de ti (bloquean tareas)
1. ~~Despliegue oficial~~ → **Docker** (decidido).
2. ~~Política de correo~~ → **función eliminada** (decidido).
3. Plazo legal de conservación y qué se borra (M9-b) → **pendiente del DPO**.
4. Política ante TSA caída: fallar o sellar sin TSA con aviso (L7).
5. Longitud del PIN: mantener 4 dígitos con bloqueo o pasar a 6 (L3/H1). Ya no bloquea: el servidor admite 4–8 dígitos y la decisión solo cambia `PIN_MIN_LENGTH`/`PIN_MAX_LENGTH`.
6. PDF reales anonimizados para afinar la extracción de datos (L6).
7. ¿Hay presupuesto para una prueba de penetración externa antes de producción? (P7).

## Riesgos
| Riesgo | Mitigación |
|---|---|
| Docker nunca se ha construido: puede haber sorpresas con `read_only`, permisos de volúmenes y el frontend sin root | Fase 0.2 primero; `verify-containers.sh` y logs |
| Cambios de seguridad sin probar en navegador/tablet real (cifrado biométrico, offline) | Fase 0.4; si falla, ese es el primer arreglo |
| Migraciones de BD (bloqueo de cuentas, `tokenVersion`, `lockedAt`, auditoría encadenada) sobre datos reales | Copia de la BD antes de cada despliegue; migraciones probadas sobre una copia |
| Cambiar `crypto_secret` o perder `secrets/`/`volumes/keys` | Copia separada y ensayo de restauración (P5) |
| Dependencias actualizadas (Python ≥ 3.11, Node ≥ 20.19) rompen entornos antiguos | Documentado; CI (Q6) |

## Flujo de trabajo con git
- Rama principal `main` siempre verde (lo que comprueba la CI: `tsc`, lint, jest, Vitest, build, pytest y auditoría de dependencias). Una rama por tarea del plan (`fix/m4-plantilla`, `feat/auditoria-base`…), un commit por tarea con código + tests + documentación, y fusión a `main` tras verificar.
- El `.gitignore` excluye secretos, `.env`, licencia, certificados, bases de datos, `uploads/`, `spooler-mock/`, binarios y dependencias. **Antes de añadir ficheros nuevos, comprobar `git status`**: si algo con datos de pacientes aparece, no se commitea.
- Cualquier remoto (GitHub/GitLab) debe ser **privado**; el historial no contiene secretos, pero sí el diseño de seguridad.
