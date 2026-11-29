# PD-02 · T-02.0 Reconocimiento previo a Row-Level Security

Inventario de `backend/prisma/schema.prisma` (ya en PostgreSQL, rama `pd-02/postgresql`) y de las consultas que
T-02.3 tendrá que cubrir con RLS. Hecho sobre el código de la rama; solo lectura, sin cambios de código.

## 1. Modelos

`TENANT_MODELS` de `backend/src/lib/tenant-filter.ts` cubre los 13 modelos con `tenantId` propio. `Tenant` (su `id`
es el departamento), `TemplateRule`, `SuperAdmin` y `GlobalTemplate` no están en esa lista.

| Modelo | tenantId | Índices y únicos (además de la PK) |
|---|---|---|
| Tenant | es el propio departamento (`id`) | `slug` único |
| Device | directo + FK a Tenant | `@@index([tenantId])`. PK `id` texto (lo fija la tablet) |
| ApiKey | directo + FK | `prefix` único; `@@index([tenantId])` |
| Webhook | directo + FK | `@@index([tenantId])` |
| WebhookDelivery | directo, **sin FK a Tenant** (solo FK a Webhook, cascada) | `[status, nextAttemptAt]`, `[tenantId, createdAt]` |
| Document | directo + FK | `[tenantId, externalId]` único; `verificationCode` único (global); `[tenantId, status]`, `[status, createdAt]`, `[status, lockedAt]`, `[revokesDocumentId]` |
| AuditLog | directo + FK | `[tenantId, chainSeq]` único; `[tenantId]`, `[timestamp]`, `[documentId]`. FK a Document `onDelete: Restrict` |
| Template | directo + FK | `[tenantId]` |
| TemplateRule | **solo por Template** (`templateId`, cascada) | ninguno propio |
| User | directo + FK | `[tenantId, operatorId]` único; `[tenantId]` |
| Setting | directo + FK; PK compuesta `[tenantId, key]` | la PK |
| DeviceMapping | directo + FK | `[tenantId, originPc]` único; `[tenantId]` |
| SignatureSlot | directo, **sin FK a Tenant** (FK a Document, cascada) | `[documentId, order]` único; `[tenantId]` |
| BiometricKey | directo + FK (cascada) | `[tenantId, status]`, `[tenantId, keyId]` |
| PendingSeal | directo, **sin FK a Tenant** (FK a Document, cascada; `documentId` único) | `[tenantId]`, `[state, nextAttemptAt]` |
| SuperAdmin | **global** (sin tenant) | `username` único |
| GlobalTemplate | **global** (sin tenant) | ninguno |

Para T-02.3a:
- `TemplateRule` no tiene `tenantId`: su política RLS debe ser un `EXISTS` sobre `Template` (o se añade la columna).
- `WebhookDelivery`, `SignatureSlot` y `PendingSeal` guardan `tenantId` sin clave ajena a `Tenant`: nada impide que
  difiera del de su Webhook/Document. La política por `tenantId` es correcta, pero conviene un `CHECK` o una
  FK compuesta `(documentId, tenantId)` para que no puedan divergir.
- `Document.verificationCode` y `ApiKey.prefix` son únicos globales: la lectura pública por código/prefijo cruza
  departamentos a propósito (sección 5).
- Los índices `[status, createdAt]`, `[status, lockedAt]`, `[state, nextAttemptAt]` sirven a trabajos globales
  (cron, workers); con RLS y un bucle por departamento hay que revisar que `tenantId` entre en ellos.

## 2. Tipos que dependían de la BD anterior y cómo quedan en PostgreSQL

- Ids y claves ajenas: `String @db.Uuid` (salvo `Device.id`, texto `TABLET-XXXXXXXXXX`, y `Setting.key`). Un id que
  no es UUID produce P2023 (404), no «no encontrado» silencioso.
- Fechas: `DateTime @db.Timestamptz(3)` en todos los modelos.
- `Document.status` sigue siendo `String` (enum pendiente, T-00.6); igual `Device.status`, `PendingSeal.state`,
  `WebhookDelivery.status`, `SignatureSlot.status/role`, `User.role`, `BiometricKey.status`.
- Campos JSON o listas guardados **como texto** (jsonb aplazado a T-02.1d):

| Campo | Contenido |
|---|---|
| `Document.extractedMetadata` | JSON `{"DNI":…,"NHC":…,…}` o `[GDPR_PURGED]` |
| `Document.evidenceJson` | niveles de evidencia (o `[GDPR_PURGED]`) |
| `Document.sealJson` | certificado de sellado y estado de la TSA |
| `Document.previousPdfSha256s`, `previousPdfPaths` | listas JSON |
| `Template.schemaJson`, `GlobalTemplate.schemaJson` | esquema de campos |
| `Webhook.events`, `ApiKey.scopes` | lista separada por comas (no JSON) |
| `WebhookDelivery.payload` | cuerpo JSON firmado |
| `PendingSeal.payload` | orden de sellado, cifrada con CRYPTO_SECRET (no es JSON legible) |
| `Device.capabilities` | JSON libre |
| `SignatureSlot.fieldNumbers` | lista `"1,2"` separada por comas |
| `User.totpBackupCodes`, `SuperAdmin.totpBackupCodes` | hashes de códigos de respaldo (JSON) |

  Además, `Document.encryptedVector`, `User.totpSecretEnc/totpPendingEnc`, `Webhook.secretEnc` y los `Setting.value`
  sensibles son texto cifrado, no JSON.
- Ordenaciones: las de `createdAt`/`timestamp` pasan a `timestamptz` sin cambios de código. `orderBy: [{ role: 'asc' }, { name: 'asc' }]`
  (`user.service.ts:34`) y `eventType` (`audit.controller.ts:90`) usan la colación de la BD: con una colación distinta
  de C el orden de acentos y mayúsculas difiere del de la BD anterior (binario). Solo afecta a la presentación.

## 3. SQL en bruto

Búsqueda de `$queryRaw`, `$executeRaw` y variantes `Unsafe` en `backend/src` fuera de `__tests__`:

- `services/health.service.ts:114`: `` prisma.$queryRaw`SELECT 1` `` (sonda de BD). Es la única. Compatible con
  PostgreSQL. Con FORCE RLS no toca ninguna tabla, así que funciona con cualquier rol.
- `src/__tests__/global-teardown.ts`: `$queryRaw` sobre `pg_database` (`LIKE` con id de ejecución parametrizado) y
  `$executeRawUnsafe('DROP DATABASE IF EXISTS … WITH (FORCE)')` con el nombre validado por `assertSafeName`. Usa la URL
  de administración de los tests (`adminUrl()` en `pg-test-utils`), nunca la de la aplicación. Ya es PostgreSQL.

No hay SQL en bruto de negocio: todo lo demás pasa por Prisma Client, así que RLS se aplica a todo.

## 4. Comparaciones sensibles al cambio

En la BD anterior, `contains`/`startsWith`/`endsWith` de Prisma no distinguían mayúsculas en ASCII.
En PostgreSQL se traducen a `LIKE`/`ILIKE` según `mode`, y sin `mode: 'insensitive'` **sí distinguen**. **Corregido en la misma PR:** las búsquedas de NHC y DNI del buscador RGPD usan `mode: 'insensitive'` (con test), como hacía la BD anterior.

| Consulta | Efecto |
|---|---|
| `services/data-subject.service.ts:46` `extractedMetadata contains "NHC":"…"` | El NHC extraído es solo dígitos (`/\d{1,20}/`), sin efecto. Desde la API v1 puede tener letras (`api-v1.routes.ts`, valida `[A-Za-z0-9-]`), y la búsqueda las compara con mayúsculas exactas. |
| `data-subject.service.ts:48` `extractedMetadata contains "DNI":"…"` | **Impacto real.** La consulta se normaliza a mayúsculas (`data-subject.service.ts:29`), pero `extractedMetadata.DNI` se guarda tal como sale del PDF (`document-intelligence.service.ts:199`, regex `/i`, solo se quitan símbolos) o tal como lo manda la API v1 (`api-v1.routes.ts:38`, admite minúsculas). Un DNI almacenado como `12345678z` ya no se encuentra con `12345678Z`. Es el buscador de derechos RGPD (acceso/supresión): un falso negativo es un incumplimiento. |
| `data-subject.service.ts:49` `signatureSlots.some signerIdNumber = dni` | Sin impacto: `signer-slots.ts:168` guarda el número en mayúsculas y sin separadores. |
| `services/health.service.ts:92` `sealJson contains '"testCertificate":true'` | Sin impacto: marca fija en minúsculas escrita por la propia aplicación. |
| `bootstrap/rename-signed-pdfs.ts:82` `description contains oldRel` | Sin impacto práctico (ruta exacta escrita por la aplicación); una pasada única de arranque. |
| `startsWith`/`endsWith` en `services/webhook.service.ts:49` y demás | Son de JavaScript, no de Prisma. |

Recomendación (T-02.1c/T-02.1d): (a) normalizar `DNI` a mayúsculas al guardar `extractedMetadata`
(extracción y API v1) y rellenar los antiguos con una migración de datos; (b) mientras tanto, usar
`mode: 'insensitive'` en las dos búsquedas de `extractedMetadata` (ILIKE, sin índice, aceptable porque va acotada por
`tenantId` y es una operación manual de IT); (c) con jsonb (T-02.1d) pasar a `path`/`equals` sobre `DNI` y `NHC` o a
una columna normalizada con índice, y dejar de buscar por trozos de JSON (`"DNI":"` también encaja con valores
anidados o con espacios distintos). Un test que guarde un DNI en minúsculas debe cubrirlo.

## 5. Consultas Prisma que no filtran por tenantId

### 5.1 Cómo funciona hoy la red de seguridad

- `lib/tenant-filter.ts`: extensión de Prisma (`$allModels.$allOperations`). Si hay `tenantId` en el contexto
  (`AsyncLocalStorage`), añade `where.tenantId` y `data.tenantId` en los 13 modelos de `TENANT_MODELS`. Si la consulta
  ya trae `tenantId` (o una clave compuesta que lo incluya) lo **respeta** aunque sea distinto del del contexto. **Sin
  contexto no filtra ni rechaza nada.** No cubre `Tenant`, `TemplateRule` ni los modelos globales.
- `lib/tenant-context.ts`: el contexto solo lo abre `middlewares/resolve-tenant.ts:64` (`tenantStore.run`), montado en
  `app.ts:164` (`app.use('/api', resolveTenant())`). Todo lo montado antes (`/api/tenants`, `/api/global-users`,
  `/api/superadmin`, `/api/verify`, `/api/v1`, `app.ts:155-161`), las rutas públicas de `PUBLIC_PATHS`, Socket.io, el
  cron, los workers y el arranque **se ejecutan sin contexto**. Ahí la protección es solo el `tenantId` explícito.
- `withAuditTransaction` (`audit.service.ts:142`) abre `prisma.$transaction` sin fijar el departamento en la BD: es el
  punto natural para el `SET LOCAL` de T-02.3b en los trabajos en segundo plano.

Resumen: de unas 237 llamadas Prisma a modelos de aplicación, las del bloque HTTP con contexto (controladores, `check-role`,
`device-auth`, servicios de documento, firma, plantillas, ajustes, dispositivos, auditoría) llevan `tenantId` explícito
y además la red de seguridad. Las que se listan a continuación son las que **no** están protegidas por ambas.

### 5.2 Trabajos globales legítimos (cruzan departamentos a propósito)

| file:line | Modelo y operación | Por qué | Qué necesita T-02.3 |
|---|---|---|---|
| `services/cron.service.ts:31` | Document findMany (PENDING) | caducidad, todos los departamentos | Bucle: listar departamentos con `app_superadmin` o una función `SECURITY DEFINER`, luego `SET LOCAL` por departamento. Hoy cada documento se actualiza ya dentro de `withAuditTransaction(doc.tenantId)` |
| `cron.service.ts:51` | Document findMany (MARKING_FOR_DELETION) | ídem | ídem |
| `cron.service.ts:97` | Document findMany (PROCESSING antiguos) | liberar bloqueos | ídem |
| `cron.service.ts:209` | Document findMany (purga RGPD) | retención | ídem; escribe luego con `doc.tenantId` (`:230`, `:244`) |
| `services/archive-renewal.service.ts:173` | Document findMany | renovar sellos de archivo | ídem |
| `archive-renewal.service.ts:54`, `:144` | Document findUnique / update por `id` | tras el listado global; sin `tenantId` | Pasar `tenantId` y fijar contexto antes de leer |
| `services/signature.service.ts:389` | PendingSeal findMany | worker de sellado pendiente | Bucle por departamento; `:397`, `:399`, `:422` ya usan `row.tenantId` o `id` |
| `services/webhook.service.ts:233` | WebhookDelivery findMany (+ Webhook) | worker de entregas | Bucle por departamento; `:212`, `:216`, `:241` actualizan por `id` sin `tenantId` |
| `services/certificate-expiry.service.ts:88` | Tenant findMany | revisión de certificados | `Tenant` sin RLS (o lectura con `app_superadmin`); sus Setting se leen luego con `tenantId` explícito (`:60`, `:69`) |
| `bootstrap/seal-audit-chain.ts:19` | AuditLog groupBy `tenantId` donde `hash` nulo | sellado inicial de la cadena | `app_migrator`/`app_superadmin`; el bucle sigue con `tenantId` (`:25-37`) |
| `bootstrap/upgrade-ciphertexts.ts:16`, `:34` | Setting findMany/update todos los departamentos | recifrado único de arranque | `app_superadmin`; el update usa la clave compuesta |
| `bootstrap/rename-signed-pdfs.ts:29` | Document findMany todos | renombrado único de arranque | `app_superadmin`; escribe con `doc.tenantId` (`:77-84`) |
| `bootstrap/initial-data.ts:45-148` | Tenant, User, Setting, Template, TemplateRule, SuperAdmin | alta de datos iniciales y aviso de credenciales por defecto | Rol de arranque (`app_migrator`/`app_superadmin`). `:148` lee `User` de todos los departamentos |

### 5.3 Consultas anteriores a la autenticación (sin contexto, por diseño)

| file:line | Modelo y operación | Por qué | Qué necesita T-02.3 |
|---|---|---|---|
| `middlewares/resolve-tenant.ts:44` | Tenant findUnique por `X-Tenant-Id` | valida el departamento antes de abrir contexto | `Tenant` sin RLS (solo contiene nombre, slug, hash de contraseña): lectura permitida a `app_user` |
| `services/tenant.service.ts:67`, `:86` | Tenant findUnique por `slug` | login de departamento | ídem. El hash `Tenant.password` queda legible por `app_user`: aceptable, pero que no salga por ninguna ruta |
| `tenant.service.ts:109`, `:113`, `:143` | Tenant findMany (públicos, por defecto) | lista pública de departamentos | ídem |
| `tenant.service.ts:129` | Setting findMany, `tenantId` del departamento por defecto | `global_center_name`, `global_logo_url` públicos | Pre-auth: hace falta `SET LOCAL` al departamento por defecto, o una política que permita solo esas dos claves |
| `services/audit.service.ts:195` | Tenant findUnique por slug por defecto | `auditGlobal` (login de SuperAdmin) | ídem; después `audit()` usa su transacción |
| `services/api-key.service.ts:87` | ApiKey findUnique por `prefix` (+ tenant) | autentica la clave y descubre el departamento | Lectura sin departamento: función `SECURITY DEFINER` o `app_superadmin` solo para esta consulta; `:96` (`lastUsedAt`) por `id` |
| `middlewares/api-key-auth.ts:31` | Tenant findUnique por `key.tenantId` | carga del departamento de la clave | `Tenant` sin RLS |
| `services/verification.service.ts:157`, `:183` | Document findUnique por `verificationCode`; Document por `id` (CSV enlazado) | `/api/verify` público: cualquier persona comprueba un CSV | Exige lectura cruzada: función `SECURITY DEFINER` que devuelva solo los campos públicos, sin que `app_user` salte RLS |
| `services/device-registry.service.ts:32` | Device findUnique por `id` presentado | login: reutiliza la identidad de la tablet. Lee la fila y compara `tenantId` en código | Con RLS devuelve null para otro departamento (equivale al «id ajeno → se emite uno nuevo» actual). Ya dentro del contexto del departamento tras el login de departamento; si no, `SET LOCAL` previo |
| `services/login-guard.service.ts:23-24` | User/SuperAdmin update por `id` | contadores de bloqueo en el login, sin `tenantId` | User: `SET LOCAL` al departamento del login. SuperAdmin: sin RLS |
| `controllers/user.controller.ts:75` vía `getUserByTenantAndOperator` | User findUnique `[tenantId, operatorId]` | login de profesional | Explícito; necesita contexto del departamento |

### 5.4 SuperAdmin y administración global (rol `app_superadmin`)

| file:line | Modelo y operación | Por qué |
|---|---|---|
| `controllers/superadmin.controller.ts:42`, `:116`, `:144`, `routes/superadmin.routes.ts:34`, `lib/auth-session.ts:92`, `services/two-factor.service.ts:41`, `:48`, `login-guard.service.ts:24`, `bootstrap/initial-data.ts:117-138` | SuperAdmin find/update/count | Tabla global, sin RLS |
| `superadmin.controller.ts:158` | Tenant findMany con `_count` de `documents` y `users` | Cuentas de **todos** los departamentos: `_count` hace un subselect sobre Document/User, necesita `app_superadmin` (con RLS un `app_user` vería 0) |
| `superadmin.controller.ts:212` | GlobalTemplate findMany | Global, sin RLS |
| `services/tenant.service.ts:165-230` | Tenant create/update/findUnique | Alta/edición desde SuperAdmin |
| `services/tenant.service.ts:263-279` | Document/AuditLog count, AuditLog findFirst, deleteMany en 9 modelos, Tenant delete | Borrado de un departamento: lleva `tenantId: id` explícito pero ajeno al contexto (id del departamento a borrar). Requiere `app_superadmin` o `SET LOCAL` a ese id dentro de la transacción. No borra `BiometricKey`, `SignatureSlot`, `PendingSeal` ni `WebhookDelivery` a mano: caen por cascada (FK), que con FORCE RLS debe ejecutarse con un rol que los vea |
| `middlewares/require-global-admin.ts:51` | User findFirst por `id` sin `tenantId` | IT del departamento por defecto administra la plataforma; comprueba `tenant.slug` después | `app_superadmin` o `SET LOCAL` al departamento por defecto |
| `controllers/global-user.controller.ts:11`, `:42`, `:54` → `UserService.getUsers()` / `updateUser(id)` / `deleteUser(id)` sin `scopeTenantId` | User findMany/updateMany/deleteMany todos | Gestión global de usuarios, tras `requireGlobalAdmin`. Cruza departamentos a propósito: `app_superadmin` |
| `socket/socket-auth.ts:63`, `:40` | Tenant findUnique por `impersonateTenantId`; User findFirst con `tenantId` del token | Autenticación del socket, sin contexto de `AsyncLocalStorage` | El socket no abre contexto: hay que fijar el departamento tras autenticar (ver 5.6) |

### 5.5 Hallazgos: consultas que no están protegidas por ambas capas (posibles huecos)

Ninguna fuga entre departamentos explotable hoy: todas las rutas inspeccionadas verifican el departamento en código.
Pero estas consultas dependen **solo** de una comprobación previa o de un argumento opcional, sin red de seguridad:

1. `modules/documents/document.repository.ts:58` `findById(id, tenantId?)`: el `tenantId` es opcional; si un llamador lo
   omite, devuelve un documento de cualquier departamento. Los cuatro llamadores actuales (`document.service.ts:54`,
   `:129`, `:163`, `:186`) lo pasan. Recomendación: hacerlo obligatorio.
2. `services/user.service.ts:28`, `:35`, `:57`, `:130`, `:138`, `:184` (`getUsers`, `getUserById`, `updateUser`,
   `deleteUser`): el `tenantId`/`scopeTenantId` es opcional y su ausencia significa «todos los departamentos». Solo
   `global-user.controller.ts` lo omite (intencional), pero la API es insegura por omisión. Recomendación: separar
   métodos globales de métodos por departamento, para que `app_user` no pueda llamar a los globales.
3. `/api/v1` (`routes/api-v1.routes.ts:85`, `:96`, `:119`, `:139`, `:182`): **sin contexto de `AsyncLocalStorage`**, así que
   la extensión no filtra. Cada consulta lleva `tenantId: req.tenantId` salvo `:96` y `:182` (`findUniqueOrThrow({ where: { id } })` sobre
   un documento recién creado o ya validado por `findDoc`). Sin hueco hoy, pero cualquier consulta nueva sin `tenantId`
   en `/api/v1` o en `api-v1-webhooks.routes.ts` no tendría defensa. Cubrirlo es una de las tareas de T-02.3b.
4. Escrituras por `id` tras una comprobación previa por `findFirst({ id, tenantId })`: `webhook.service.ts:105`, `:113`;
   `api-key.service.ts:77`; `device-registry.service.ts:58`, `:119`; `user.service.ts:138` (`findFirstOrThrow({ where: { id } })`
   tras `updateMany` acotado). Seguras por el orden de las llamadas; con RLS pasan a estar blindadas.
5. `modules/documents/document.repository.ts:94`, `:122`, `:153`, `:201`, `:243`, `signature.service.ts:572`, `:614`: relecturas
   `findUnique(OrThrow)({ where: { id } })` dentro de la transacción que ya validó `tenantId`. Seguras.
6. `TemplateRule` (`document-upload.service.ts:71` acota por `template: { tenantId }`; `template.controller.ts:175`, `:177`
   por `templateId` tras comprobar la plantilla): sin `tenantId` propio y fuera de `TENANT_MODELS`, no hay red de seguridad.
   En `template.controller.ts:170` la comprobación del dueño está en una rama; revisarla al añadir RLS.
7. `data-subject.service.ts` y `services/health.service.ts`: llevan `tenantId`; su problema es de comparaciones (sección 4).

No se encontraron consultas Prisma en `socket.service.ts`, `routes/agent.routes.ts`, `telemetry.routes.ts` ni
`verify.routes.ts` fuera de las ya listadas.

### 5.6 Qué cruza contexto y cuál no

| Origen | ¿Contexto ALS hoy? | Para RLS |
|---|---|---|
| Rutas tras `resolveTenant` (`/api/*`) | Sí | `SET LOCAL` en la misma transacción que la petición |
| `/api/v1` (clave de API) | No (`req.tenantId` a mano) | Abrir contexto en `requireApiKey` tras autenticar |
| Socket.io (`socket-auth.ts`) | No | Los eventos no consultan Prisma; solo la autenticación. Basta fijar contexto en ella |
| Cron y workers (`cron.service`, `webhook.service`, `signature.service`, `archive-renewal`) | No | Lista global con rol privilegiado + `withAuditTransaction(tenantId)` con `SET LOCAL` |
| Arranque (`bootstrap/*`, `server.ts:43-55`) | No | Rol privilegiado puntual (`app_migrator`) |
| Rutas públicas (`/api/tenants/*`, `/api/verify`, `/api/health`) | No | `Tenant` legible; lecturas públicas por función `SECURITY DEFINER` |

## 6. Conclusiones para T-02.3

- Sin contexto la extensión de hoy no consulta ni rechaza: T-02.3b debe invertirlo (sin `tenantId` en el contexto, error)
  y rechazar un `tenantId` explícito distinto del del contexto. Las excepciones se piden con un cliente explícito
  (`app_superadmin`/`app_migrator`), no con la ausencia de contexto.
- Tres perfiles de acceso, no dos: (a) petición de departamento (`app_user` + `SET LOCAL app.tenant_id`); (b) trabajos
  globales (cron, workers, arranque): listar con rol privilegiado y procesar **por departamento** con `SET LOCAL`;
  (c) SuperAdmin y administración global (`app_superadmin`).
- `withAuditTransaction` ya recibe el `tenantId` y envuelve las transacciones de todos los trabajos: es el sitio donde
  fijarlo. Las lecturas globales previas (`cron.service.ts:31/51/97/209`, `signature.service.ts:389`,
  `webhook.service.ts:233`, `archive-renewal.service.ts:173`) son las que necesitan el rol privilegiado.
- Lecturas pre-autenticación que necesitan solución: `Tenant` por `slug`/`id` (dejar sin RLS), `ApiKey` por prefijo,
  `Document` por `verificationCode` (`/api/verify`) y `Setting` del departamento por defecto
  (`tenant.service.ts:129`). Recomendado: funciones `SECURITY DEFINER` mínimas en lugar de dar `BYPASSRLS`.
- `Tenant`, `SuperAdmin` y `GlobalTemplate` sin RLS (o con políticas propias); `TemplateRule` con política vía `Template`.
  Valorar claves ajenas compuestas `(documentId, tenantId)` para `SignatureSlot`/`PendingSeal`/`AuditLog`.
- El borrado de departamento (`tenant.service.ts:263-279`) y su cascada tienen que ejecutarse con rol privilegiado.
- Endurecer las firmas con `tenantId` opcional (`DocumentRepository.findById`, `UserService.*`) antes de activar RLS.
- Test de fuga (T-02.3c): incluir `/api/v1`, `/api/verify`, el login con identidad de tablet y los workers.
- Antes de T-02.3 o dentro de T-02.1c: arreglar la búsqueda RGPD por DNI (sección 4).
