# Auditoría de código — Clinical Print Sign

Fecha: 2026-11-27 · Rama: `main` (commit `a51788f`) · Alcance: los 392 archivos versionados, salvo `node_modules`, `venv`, `dist`, `build`, `.git` y lockfiles.

Método: lectura completa de cada módulo, con búsquedas cruzadas en todo el repositorio para confirmar usos. No se ha ejecutado código ni modificado ningún archivo fuente. Los hallazgos marcados con ✔ los he vuelto a comprobar personalmente en el código después de la revisión por módulos. Los números de línea son reales: incluyen las líneas en blanco.

> **Aviso sobre el encargo.** El proyecto **no integra ningún proveedor de IA ni de modelos de lenguaje**. He buscado OpenAI, Anthropic, Gemini, Mistral, Cohere, Ollama, `llm`, `completion`, `gpt-` y `claude-` en todo el repositorio, y no aparece ninguno. El `DocumentIntelligenceService` (`backend/src/services/document-intelligence.service.ts`) extrae texto de los PDF con `pdf-parse` en un proceso hijo y aplica expresiones regulares y palabras clave. No hay prompts, tokens ni modelos.
>
> Por eso, el apartado de «integración con IAs» se aplica aquí a las **integraciones externas reales**, que siguen el mismo patrón de riesgo:
> - el motor PDF en Python (FastAPI);
> - la TSA (sello de tiempo);
> - el SIEM por syslog;
> - los webhooks salientes;
> - el agente de Windows.

---

## 1. Resumen ejecutivo

**El proyecto está en mejor estado del que sugiere la descripción de partida.** La seguridad está pensada con cuidado:
- auditoría con cadena de hash;
- cifrado del vector biométrico en la tablet;
- aislamiento por departamento (*tenant*);
- CSP, límites de tamaño y TOTP;
- secretos como Docker secrets.

Hay una batería de tests de seguridad amplia (60 archivos jest, 16 de Vitest y 9 de pytest), nombrada según la auditoría de seguridad anterior. El código muerto es **poco y localizado**: un logger del frontend que no se usa, un stub, unos cuantos exports, assets de la plantilla de Vite y un par de scripts rotos. No es un problema sistémico.

**Los problemas reales son de crecimiento orgánico:**
- **Lógica clave duplicada con divergencias.** Las comprobaciones de autenticación se repiten en 4 middlewares y en el socket. Hay dos CRUD de departamentos con reglas distintas. Las reglas de firmantes, campos y evidencias están copiadas a mano entre backend, tablet y la herramienta del custodio.
- **Funciones-dios en el camino crítico:**
  - `processSignature`: unas 345 líneas y 12 parámetros posicionales.
  - `flatten_pdf` del motor: unas 230 líneas, dentro de un `main.py` de 1366.
  - `DocumentEditor.tsx`: 555 líneas.
  - `useDocumentEditor.ts`: 407 líneas.
- **Integraciones externas montadas a mano.** Hay cinco `fetch` al motor en cuatro archivos, con URL por defecto, timeouts y mapeo de errores distintos.
- **Configuración repartida.** Unas 70 lecturas sueltas de `process.env` y `os.getenv`. Varias variables que el código lee **no llegan al contenedor** porque `docker-compose.yml` no las pasa.
- **Errores tragados en procesos de fondo.** La renovación de sellos de archivo, la caducidad de documentos y la cola offline fallan sin avisar.

### Los 5 problemas más graves

1. **Exposición de datos innecesaria en la API** (✔).
   - `GET /api/superadmin/tenants` devuelve el modelo `Tenant` completo, **incluido el hash bcrypt de la contraseña del departamento** (`backend/src/controllers/superadmin.controller.ts:155-163`, y también en las líneas 183 y 206).
   - `GET /api/documents` no pagina y devuelve todos los campos de todos los documentos del departamento, incluidos `encryptedVector`, `signNonceHash` y `evidenceJson` (`backend/src/modules/documents/document.repository.ts:15-25`).
2. **La validez a largo plazo del sellado (B-LTA) es frágil** (✔).
   - En la renovación nocturna, un único PDF ausente aborta toda la tanda y vuelve a bloquearla cada noche. Motivo: `readFile` está fuera de cualquier `try` (`backend/src/services/archive-renewal.service.ts:45`) y el bucle no aísla errores (`:110-117`).
   - Una caducidad `null` saca el documento de la renovación para siempre (`:69`, `:80`).
   - La herramienta del custodio marca como «FALLO» todo PDF en B-LTA o renovado, porque valida solo la última firma y exige cobertura `ENTIRE_FILE` (`tools/biometric-escrow/escrow.py:363-366`).
3. **La cola offline de firmas no es fiable y guarda datos sensibles en claro.**
   - Solo se reenvía mediante Background Sync, que no existe en Safari/iPadOS ni en Firefox (`frontend-tablet/src/features/signatures/services/SignatureSyncService.ts:77,103-110`).
   - Los conflictos no se muestran en ninguna pantalla.
   - IndexedDB guarda sin cifrar las imágenes de las firmas, el DNI de los firmantes, el JWT y el token del dispositivo (`SignatureSyncService.ts:78-100`).
4. **Fallos funcionales en el flujo de firma y en el editor de plantillas** (✔ por lectura; falta confirmarlos en ejecución).
   - El temporizador de inactividad del editor no llega a vencer (`frontend-tablet/src/hooks/useIdleTimer.ts:17-47,49-73` con `useDocumentEditor.ts:103-111`), así que los documentos se quedan bloqueados en PROCESSING.
   - El editor de plantillas pierde las ediciones sin guardar cada vez que llega un evento de socket (`pages/admin/TemplateBuilder.tsx:49,60` y `features/templates/hooks/useTemplateEditor.ts:68-81`).
5. **Comprobaciones de autenticación duplicadas y desalineadas.**
   - La verificación del JWT, la cuenta activa, `mustChangeSecret` y TOTP se repiten en `check-role.ts:41-70,126-141`, `require-global-admin.ts:30-50,73-84`, `require-superadmin.ts:24-57`, `device-auth.ts:69-80` y `socket/socket-auth.ts:56-71`.
   - Ya hay divergencias: el socket de SuperAdmin **no exige 2FA**, y `device-auth.ts:32` **deja pasar** una tablet bloqueada si la base de datos falla (`.catch(() => true)`).

Otros problemas graves, inmediatamente después de estos cinco:
- `cron.service.ts:59` se traga el error del borrado del PDF caducado y aun así registra en la auditoría «Archivo físico eliminado» (RGPD).
- `deleteTenant` borra la cadena de auditoría y deja PDF y certificados en disco (`tenant.service.ts:171-198`).
- El job E2E de CI no puede pasar: el modo standalone fuerza `prisma/dev.db` (`backend/src/lib/prisma.ts:7-18`) y el job no genera licencia.
- El agente de Windows no confía en el certificado autofirmado que genera el instalador.

---

## 2. Mapa del proyecto

```
PC clínico ── windows-agent (chokidar + axios) ── POST /api/documents/upload ──┐
                                                                               ▼
Tablet (React PWA) ⇄ REST /api + Socket.io ⇄ nginx proxy ⇄ backend (Express + Prisma/SQLite)
   │ IndexedDB (Dexie): cola offline                          │   ├─ fetch → python-pdf-engine (FastAPI)
   │ sw.js: Background Sync                                   │   │           └─ TSA (HTTP, opcional)
   └─ /verificar (pública)                                    │   ├─ webhooks HTTPS (HIS)
                                                              │   ├─ syslog TCP/UDP → SIEM
HIS ─ SDK TS/.NET ─ /api/v1 (clave de API) ───────────────────┘   └─ cron: caducidad, retención, renovación B-LTA
Custodio ─ tools/biometric-escrow (offline): Shamir 2/3, descifrado del vector, acta
```

### Backend (`backend/src`)
- **Arranque.** `server.ts` crea http y Socket.io, comprueba la licencia, ejecuta los `bootstrap/*` (migración de cifrados, renombrado de PDF, sellado de la cadena de auditoría) y arranca cron y webhooks.
- **Middlewares** (`app.ts`), en este orden: requestId, trust proxy, helmet, CORS (`lib/origin-policy`), parser JSON (1 MB, o 10 MB solo en `/sign`) y licencia en solo lectura.
- **Rutas antes de `resolveTenant`:** `/api/tenants`, `/api/global-users`, `/api/superadmin`, `/api/verify` y `/api/v1` (que autentica con `requireApiKey`).
- **`resolveTenant`** lee `X-Tenant-Id` y lo guarda en AsyncLocalStorage. `lib/prisma.ts` aplica `withTenantFilter` (`prisma.$use`).
- **Rutas después de `resolveTenant`:** documents, templates, users, settings, devices, certificate, telemetry, crypto, audit, data-subject, health y agent.
- **Organización.** Conviven tres estilos:
  - `modules/documents/` (controller, service, repository);
  - `controllers/` + `routes/` + `services/`;
  - lógica escrita directamente en los archivos de rutas: api-v1, settings, users-TOTP, superadmin-TOTP, devices y data-subject.

### Flujo principal de datos (firma)
1. El agente sube el PDF.
2. `DocumentUploadService` extrae el texto, asigna la plantilla por palabras clave y extrae los metadatos del paciente.
3. Se guarda como PENDING y se emite por socket.
4. La tablet hace *claim* (pasa a PROCESSING), captura la firma y el vector biométrico (cifrado RSA-OAEP en la tablet) y hace POST a `/sign`. Si no hay red, va a IndexedDB y la reenvía el SW.
5. `SignatureService.processSignature` valida el cerrojo, los firmantes y la evidencia, y llama a `TsaService.flattenAndSign`, que es en realidad el cliente del motor.
6. El motor aplana las firmas, añade la hoja de evidencias, el QR/CSV y el vector adjunto, sella en PAdES B-T o B-LTA y pide el sello a la TSA.
7. El backend guarda el PDF sellado, registra la auditoría encadenada, emite los webhooks y el syslog, y pasa el documento a COMPLETED.

### Frontend (`frontend-tablet/src`)
- `main.tsx` distingue entre `/verificar` (pública) y `TenantProvider` → `App`.
- `App` no usa router: es un `switch` sobre `currentView`. Según el rol muestra `AppLayout` (IT: bandeja, plantillas, firmados, registro, ajustes) o `KioskLayout` (profesionales).
- Datos:
  - REST con `lib/api.ts` (axios; tokens en localStorage);
  - socket con `useSocket`/`useDocuments`;
  - firma con `useDocumentEditor` → `useSignatureFlow` → `SignatureSyncService` → Dexie/`sw.js`.

### Motor (`python-pdf-engine`)
`main.py` (1366 líneas) contiene todo: modelos, renderizado, evidencias, QR, sellado, TSA y rutas. `engine_config.py` valida parte de la configuración al arrancar.

| Endpoint del motor | Lo llama |
|---|---|
| `POST /api/pdf/flatten` (`main.py:878-1125`) | `backend/src/services/tsa.service.ts:182` |
| `POST /api/pdf/validate-cert` (`:1212-1269`) | `tsa.service.ts:86` |
| `POST /api/pdf/renew-archive-timestamp` (`:1161-1206`) | `archive-renewal.service.ts:30` |
| `POST /api/pdf/revocation-form` (`:1302-1340`) | `revocation.service.ts:83` |
| `GET /health` (`:1346-1353`) | `health.service.ts:51` |
| `POST /api/pdf/sign` (`:1127-1158`) | **ninguno** (solo tests) → DUDOSO |

---

## 3. Hallazgos

Formato de cada hallazgo: **ID · ubicación**, descripción, **Impacto** (I) y **Riesgo de tocarlo** (R), con Alto/Medio/Bajo, y propuesta.

### 3.1 Arquitectura de integraciones externas (equivalente a «proveedores»)

No existe una capa común. Cada llamada está montada a mano con `fetch` nativo.

| Integración | Ubicación | URL por defecto | Timeout | Reintentos | Errores |
|---|---|---|---|---|---|
| Motor `/flatten` | `tsa.service.ts:176-249` | `localhost:8000` | 15 s (AbortController manual) | No | 401→502; 422/503 tal cual; 504; resto 502 |
| Motor `/validate-cert` | `tsa.service.ts:78-106` | `localhost:8000` | 15 s | No | 503/502; 4xx tal cual |
| Motor `/revocation-form` | `revocation.service.ts:79-97` | `localhost:8000` | 15 s | No | 502 genérico (el 401 no se distingue) |
| Motor `/renew-archive-timestamp` | `archive-renewal.service.ts:27-36` | `localhost:8000` | 60 s | No | Solo log |
| Motor `/health` | `health.service.ts:48-59` | **`python-engine:8000`** | 3 s | No | Sin `X-Engine-Key` |
| TSA | solo el motor (`main.py:661-672`) | digicert, fijada en el código (`:665`) | 5 s por sello; OCSP/CRL sin timeout | No | Política strict/fallback |
| Webhooks | `webhook.service.ts:180-263` | por webhook, con lista blanca | 10 s | 8, con espera exponencial | Persistidos |
| SIEM | `siem.service.ts` | `SIEM_*` | — | Reconexión cada 10 s, cola de 1000 | Solo log; TCP sin TLS |

| ID | Ubicación | Descripción | I | R | Propuesta |
|---|---|---|---|---|---|
| INT-1 ✔ | `tsa.service.ts:83-91,176-187`; `revocation.service.ts:80-88`; `archive-renewal.service.ts:27-36`; `health.service.ts:49-51` | Cinco clientes del motor escritos a mano. La URL por defecto difiere: `health` usa `python-engine:8000` y el resto `localhost:8000`, así que sin `PYTHON_ENGINE_URL` el health dice «motor caído» mientras la firma funciona, o al revés. La cabecera `X-Engine-Key` se construye en 4 sitios; hay dos mecanismos de timeout y cuatro mapeos de error distintos. | M | B-M | `lib/engine-client.ts` con `engineUrl()`, `engineFetch(path, body, {timeoutMs})` (clave + timeout) y `mapEngineError(res)`. URL, clave y timeouts en `config.ts`. |
| INT-2 | `tsa.service.ts:73-250`; `pdf-engine.service.ts:1-3` | `TsaService` no habla con ninguna TSA: es el cliente del motor. `pdf-engine.service.ts` es un stub que solo reexporta un tipo. | M | M (unos 12 tests hacen `jest.mock('…/tsa.service')`) | Renombrar a `pdf-engine.client.ts` dentro de INT-1 y borrar el stub. |
| INT-3 | `tsa.service.ts:222,96`; `revocation.service.ts:96` | No se validan las respuestas del motor: el PDF sellado se acepta sin comprobar `Content-Type` ni la cabecera `%PDF`, y el JSON de `validate-cert` se convierte con un cast. En cambio, `archive-renewal.service.ts:65` sí valida. | M | B | Comprobar `%PDF-` y el tamaño mínimo; esquema zod para `CertificateInfo`. |
| INT-4 | `python-pdf-engine/main.py:806-816,830,672,746` vs `tsa.service.ts:179` | Con B-LTA, el motor puede firmar hasta 3 veces, con varias llamadas a la TSA y a OCSP/CRL sin timeout. El peor caso supera los 15 s del backend, que devuelve 504 mientras el motor sigue trabajando. | M | M | Presupuesto total de tiempo en el motor, timeout en los fetchers de validación y alinearlo con el backend. |
| INT-5 | `main.py:661-672,711-713,716-730,746,1363` | `TSA_URL`, `ENABLE_TSA`, `PADES_*` y `ENGINE_HOST` se leen con `os.getenv` en cada petición, y el PEM de raíces se lee de disco en cada sellado. Un `PADES_LEVEL` inválido pasa a B-T sin avisar; un `TSA_URL` sin https da 500 en cada petición en lugar de abortar al arrancar. | M | B | Un `EngineSettings` validado al arrancar en `engine_config.py`. |
| INT-6 | `webhook.service.ts:238-245,35,138-142` | Las entregas son secuenciales con 10 s de timeout: un receptor lento retrasa a todos los departamentos (hasta 200 s por lote de 20). `enqueueEvent` crea en bucle. No hay resolución DNS ni bloqueo de IP privadas, aunque sí hay lista blanca de hosts definida por IT. | M | B | Concurrencia limitada por host, `createMany`, y documentar el riesgo de SSRF con comodines. |
| INT-7 | `siem.service.ts:80` | Syslog por TCP en claro. | B-M | B | Opción TLS (`tls.connect`). |
| INT-8 | `windows-agent/agent.js:184-191`; `setup-install.sh:182-185` | El agente usa axios sin CA propia, y el certificado autofirmado tiene `CN=firmaclinica.local` sin SAN. La subida HTTPS fallará. Bajar a HTTP tampoco vale: el 301 del proxy (`nginx-proxy.conf:20-22`) convierte el POST en GET. | A | B | `AGENT_CA_FILE` → `https.Agent({ca})`, escrito por `install.bat`; certificado con SAN igual a `PUBLIC_BASE_URL`. |
| INT-9 | `agent.js:190,195-196,220-223,93-96,213-218` | El timeout de 10 s cubre PDF de hasta 20 MB, y el reintento **duplica** documentos (no hay idempotencia en `/upload`). Si `renameSync` falla tras un 201, se vuelve a subir. Un 429 cuenta como error y a los 10 intentos el archivo va a `errores`. | M-A | M | SHA-256 como clave de idempotencia deduplicada en el backend, timeout configurable, 429/408 con `Retry-After`. |

### 3.2 Seguridad

| ID | Ubicación | Descripción | I | R | Propuesta |
|---|---|---|---|---|---|
| SEC-1 ✔ | `controllers/superadmin.controller.ts:155-163,183,206` | Las respuestas de SuperAdmin incluyen el **hash bcrypt** de la contraseña del departamento. POST y PUT no validan la longitud mínima, no protegen el departamento por defecto (permiten renombrar su slug, desactivarlo o borrarlo) y no auditan nada. Duplica `TenantService` (`tenant.service.ts:116-198`) con otras reglas. | A | M | `select` sin `password` y delegar en `TenantService`. POST/PUT/DELETE solo los usa `f5-h1-must-change-secret.test.ts:172,178`: valorar si se retiran. |
| SEC-2 ✔ | `modules/documents/document.repository.ts:15-25` | `findMany` sin `select` ni `take`, con `include: { template: true }`: devuelve el vector biométrico cifrado, `signNonceHash`, `evidenceJson` y el `schemaJson` de cada plantilla. Lo usa `pages/admin/AuditLogList.tsx:26` sin filtro. | A | M | `select` explícito y paginación por cursor, como en `api-v1.routes.ts:114-141`. |
| SEC-3 | `socket/socket-auth.ts:56-71` | Un SuperAdmin que impersona por socket no tiene que cumplir el 2FA. Por HTTP sí se exige (`check-role.ts:67`). | M | B | Un único `assertSuperAdminUsable()` (ver DUP-1). |
| SEC-4 | `middlewares/device-auth.ts:32` | `isTabletUsable(...).catch(() => true)`: si la base de datos falla, una tablet bloqueada pasa. `requireTabletDevice` (`:113-116`) sí falla en cerrado. | M | B | Responder 503 ante el error. |
| SEC-5 | `SignatureSyncService.ts:78-100`; `lib/db.ts:94` | IndexedDB sin cifrar: imágenes de las firmas, nombre y DNI de los firmantes, JWT y token del dispositivo. Los conflictos se conservan indefinidamente. | A | M | Cifrar el payload con una clave de sesión no exportable (WebCrypto), guardar lo mínimo y purgar los conflictos. |
| SEC-6 | `lib/api.ts:18-21` | JWT, token del dispositivo y rol en localStorage. Lo mitiga la CSP `script-src 'self'`, y no hay `dangerouslySetInnerHTML`. | M | A | Asumirlo y documentarlo; cookies HttpOnly a largo plazo. |
| SEC-7 | `GeneralSettingsTab.tsx:39-47`; `useSignedDocuments.ts:74,83` | «Solicitar PIN al ver/eliminar» se aplica solo en el cliente y por dispositivo (localStorage). | M | B | Ajuste del servidor validado en el backend. |
| SEC-8 | `main.py:637-646` | `resolve_signer` devuelve al cliente el error de la librería al fallar la contraseña del .p12 (sirve de oráculo de contraseñas; `validate_cert` lo evita en `:1233-1235`). No tiene límite de tamaño y no comprueba un posible `None`. | M | B | Un único `load_p12()` con mensaje genérico (ver DUP-6). |
| SEC-9 | `engine_config.py:110-113` | `ENGINE_DEV_CERT=true` se acepta en producción; solo genera un aviso en el log. Se sellaría con un certificado autofirmado. | M | **M** (reclasificado) | **Resuelto con un aviso visible, no abortando.** Abortar rompería el modo demo que ofrece `setup-install.sh:74-77` (la imagen corre siempre con `ENVIRONMENT=production`) y el job E2E (`ci.yml:130`). Se descartó una doble confirmación (`ENGINE_DEV_CERT_ACK`): el instalador la escribiría con el mismo «sí». Ver §7. |
| SEC-10 | `main.py:837,1020,1056,1072,1088,1095,1199` | El texto de las excepciones internas llega al cliente, y el backend lo propaga (`tsa.service.ts:205`). | B | B | Registrar el detalle en el log y devolver un mensaje fijo. |
| SEC-11 | `main.py:906,1109-1115` | `document_id` es texto libre y se escribe en cabeceras HTTP y en el pie de página (CR/LF). | B | B | Patrón `^[A-Za-z0-9-]{1,64}$`. |
| SEC-12 | `nginx-proxy.conf:25-27`; `nginx-verify-public.conf.example:18` | El 443 con `server_name _` atiende cualquier `Host`. Si se abre a Internet para la verificación pública, queda expuesta toda la aplicación. | M | M | `default_server` con `ssl_reject_handshake on` y `server_name` explícito, o un listener aparte. |
| SEC-13 ✔ | `setup-install.sh:175` | `chmod -R 755` sobre uploads, certificados y BD: al volver a ejecutarlo, los PDF de pacientes y `key.pem` quedan legibles por todos. Además regenera todos los secretos si falta `.env` pero existe `./secrets` (`:90-118`), incluido `crypto_secret`, y las contraseñas cifradas quedan ilegibles. | M-A | M | `find -type d -exec chmod`, y no regenerar secretos existentes. |
| SEC-14 | `scripts/migrate-secrets.sh:28` | No quita las comillas: con `CRYPTO_SECRET="…"` la clave cambia y los `.p12` cifrados quedan ilegibles (`backup.sh:42` sí las quita). | M | B | Quitar las comillas igual que `backup.sh`. |
| SEC-15 | `backend/package.json:20` | Los assets de pkg incluyen `prisma/**/*`, y por tanto la `dev.db` local con datos dentro del `.exe`. | M | B | Excluir `*.db` de los assets. |
| SEC-16 | `backend/.dockerignore` | No excluye `keys-dev/` (con la clave privada biométrica local) ni `downloads/`: llegan a la capa *builder*. | B | B | Añadirlos. |
| SEC-17 | `UserForm.tsx:16,36` | PIN `'1234'` precargado al crear un usuario (hay cambio obligatorio, pero aun así). | B | B | Campo vacío. |

Estado correcto, comprobado:
- Solo está versionada `backend/keys/public_key.pem`, que es pública.
- `.env`, BD, uploads y `keys-dev/` están en `.gitignore`.
- No hay `$queryRaw` con datos de usuario.
- El análisis de PDF corre en un proceso hijo con entorno mínimo y límite de memoria.
- El código no desactiva TLS.
- La CSP es estricta.

### 3.3 Robustez y fallos funcionales

| ID | Ubicación | Descripción | I | R | Propuesta |
|---|---|---|---|---|---|
| ROB-1 ✔ | `archive-renewal.service.ts:45,69,80,89,110-117` | Un archivo ausente aborta toda la tanda y la vuelve a bloquear cada noche (orden `archiveExpiresAt asc`). Una caducidad `null` se guarda y el documento sale de la consulta para siempre. El `rename` se hace dentro de la transacción, antes del commit. | A | B | `try` por documento, contador de intentos, conservar la fecha anterior si llega `null`, y `rename` después del commit. |
| ROB-2 ✔ | `tools/biometric-escrow/escrow.py:346-369` | `check_pades` valida `sigs[-1]` y exige `ENTIRE_FILE`. En B-LTA la última firma es un `/DocTimeStamp`, y tras una revisión incremental la `/Sig` no cubre el archivo entero. Resultado: acta «CON INCIDENCIAS» en todo PDF B-LTA o renovado. `PADES_LEVEL` vale `B-T` por defecto, así que hoy solo afecta a quien active B-LTA. | A | B | Validar la primera `/Sig`, aceptar `ENTIRE_REVISION` cuando después solo hay DSS o DocTimeStamp, y validar los sellos de documento. Test con un PDF B-LTA real. |
| ROB-3 ✔ | `cron.service.ts:57-75` | `unlink(...).catch(() => {})` y, aun así, `pdfFilePath: null` y la auditoría «Archivo físico eliminado». El PDF puede quedarse en disco sin referencia. La purga RGPD (`:237`) solo ignora ENOENT. | A | B | Mismo criterio que en `:237`. |
| ROB-4 | `tenant.service.ts:171-198` | `deleteTenant` borra `auditLog` en bloque sin auditar la baja y no borra `uploads/<tenantId>` ni `certs/<tenantId>.p12`. | A | M | Auditar con `auditGlobal`, borrar o poner en cuarentena los archivos, y valorar una baja lógica. |
| ROB-5 ✔ | `frontend-tablet/src/hooks/useIdleTimer.ts:17-47,49-73`; `useDocumentEditor.ts:103-111` | `onIdleTimeout` se recrea en cada render y es dependencia de `resetTimer`. Al saltar el aviso, el render que provoca reinicia el contador: no se libera el documento ni se pide la tablet. | A | B | `useCallback` y guardar `onTimeout` en un ref dentro del hook. |
| ROB-6 | `pages/admin/TemplateBuilder.tsx:49,60`; `useTemplateEditor.ts:68-81` | `initialElements` es un array nuevo en cada render, y el efecto resetea el formulario cada vez que App se vuelve a renderizar (con cada evento de socket). Además, el `JSON.parse` de `:60` no tiene `try`. | A | B | `useMemo` y resetear solo cuando cambie `templateId`. |
| ROB-7 | `SignatureSyncService.ts:77,103-110`; `useNetworkSync.ts:23-75`; `public/sw.js:118-194` | Solo hay Background Sync (no existe en Safari/iPadOS ni en Firefox). El estado offline se decide solo con `navigator.onLine`. Mover a conflictos y borrar van en dos transacciones (`sw.js:176-177`). Los conflictos no tienen interfaz. El efecto se reinstala con cada cambio de `pendingCount`. | A | M | Reenvío también desde la página (`online`/`visibilitychange`), encolar ante errores de red, una sola transacción y una pantalla de conflictos. |
| ROB-8 | `lib/api.ts:70-77` | Ante un 401 borra `device_token` y `current_tenant_id` (la tablet pierde el emparejamiento) pero no el rol, y redirige a `/login`, que no existe. | M | M | Una única `clearSession()`. |
| ROB-9 | `SuperAdminLayout.tsx:7` vs `App.tsx:40-47` | Segunda instancia de `useAuth()`: al cerrar sesión, App no se entera. | M | B | AuthContext o props. |
| ROB-10 | `TemplatePdfCanvas.tsx:141` | react-pdf pide `/api/templates/:id/download` sin `Authorization`, y la ruta lo exige (`template.routes.ts:45`): probable 401. | M | B | Descargar el blob con `api`. |
| ROB-11 ✔ | `routes/api-v1.routes.ts:189-190` | La cancelación por la API v1 se audita dos veces: `softDelete` ya registra `DOCUMENT_CANCELLED` (`document.repository.ts:232-238`). | M | B | Quitar la línea 190. |
| ROB-12 ✔ | `routes/user.routes.ts:31` | La etiqueta TOTP es literalmente `` `@` ``: todas las cuentas IT aparecen igual en la app de autenticación. | B-M | B | `${operatorId}@${tenantName}`. |
| ROB-13 | `main.py:1090-1096` | Cualquier excepción dentro de `fitz.open` se convierte en 422 «PDF corrupto» y no se registra. | M | B | 422 solo para la apertura del PDF; el resto, 500 con `logger.exception`. |
| ROB-14 | `main.py:937-946,113-114,135-147,961-967,1143-1148,1177-1179` | Elementos que no son objeto dan 500. No hay límites de número de elementos, de `valor` ni de `encrypted_vector`. Una firma puede caer fuera de la página y el documento se sella igual. `renew` lee el archivo entero antes de comprobar el tamaño. | M | B | Modelo Pydantic con `max_length`, comprobar el rectángulo dentro de la página y un `read_upload()` común. |
| ROB-15 | 27 `logger.error` antes de `sendError` (device, settings, template, tenant, superadmin, user, global-user) | Errores registrados dos veces, y los 4xx esperados se registran como error. | B | B | Solo `sendError`/`next(err)`. |
| ROB-16 | `useSignedDocuments.ts:31-33`; `AuditLogList.tsx:28-30`; `TemplateList.tsx:27-28`; `DeviceMappingManagement.tsx:42-43`; `ApiIntegrationSettings.tsx:66-68` | Errores tragados o solo en consola: la interfaz muestra «No hay documentos» cuando en realidad falló la carga. | M | B | `apiErrorMessage` + `notify`. |
| ROB-17 | `GlobalErrorBoundary.tsx:24-31` | Recarga siempre a los 3 s: pierde la firma en curso y entra en bucle si el error se repite. | M | B | Botón de recarga y límite de reintentos. |
| ROB-18 | `escrow.py:277,334,550,565` | `json.loads` fuera del `try`; documento sin cerrar; errores de E/S y de PEM acaban en traza. | B | B | Envolverlos en `EscrowError` y usar `with fitz.open`. |
| ROB-19 | `template.controller.ts:74-76,169-184` | Archivos de plantilla huérfanos cuando falla la validación o se borra la plantilla. | B | B | `unlink` en esos dos caminos. |

### 3.4 Duplicación

| ID | Ubicación | Descripción | I | R | Propuesta |
|---|---|---|---|---|---|
| DUP-1 | `check-role.ts:41-70,126-141`; `require-global-admin.ts:30-50,73-84`; `require-superadmin.ts:24-57`; `device-auth.ts:69-80`; `socket-auth.ts:56-71` | Verificación de JWT + cuenta activa + `mustChangeSecret` + TOTP repetida 5 veces, ya con divergencias (SEC-3, SEC-4). `issuer`/`audience` repetidos en 10 sitios; el mensaje `TOTP_ENROLLMENT_REQUIRED` en 4. `require-superadmin.ts:54` reutiliza `allowPendingSecretChange` para saltarse también el TOTP. | M | A | `lib/auth-tokens.ts`: `verifyUserToken`, `verifySuperAdminToken`, `JWT_OPTS` y `checkAccountGates(account, opts)`. |
| DUP-2 | `superadmin.controller.ts:152-238` vs `tenant.service.ts:116-198` | Dos CRUD de departamentos (ver SEC-1). | A | M | Delegar en `TenantService`. |
| DUP-3 | `user.controller.ts:81-138` vs `superadmin.controller.ts:43-91`; `user.routes.ts:43-56` vs `superadmin.routes.ts:31-41` | Login con bloqueo y 2FA duplicado; desactivación de TOTP duplicada. Tres limitadores idénticos en `superadmin.routes.ts:13,17,42`. | M | M | `authenticateWithLockout()` en `login-guard.service`. |
| DUP-4 | `api-v1.routes.ts:7,87-104` vs `document.service.ts:20-37` | La API v1 reimplementa la subida y el emit por socket, e importa `pdfUpload` de otro archivo de rutas. | M | M | `lib/uploads.ts` y `DocumentService` común. |
| DUP-5 | `document.routes.ts:33-64` vs `template.routes.ts:13-41` | Configuración de multer copiada, con un fallback `'sistemas'` al que nunca se llega. | B | B | Una fábrica `pdfDiskUpload(subdir)`. |
| DUP-6 | `tsa.service.ts:144-173`; `certificate-expiry.service.ts:22,68-80`; `certificate.controller.ts:48`; motor `main.py:643,1232`; `engine_config.py:103,113` | La ruta y el descifrado del `.p12` del departamento están en 3 sitios del backend; la carga PKCS#12, en 4 del motor. `certificate_summary` (`main.py:847-857`) frente a `validate_cert` (`:1239-1268`). | M | B | `loadTenantSealCertificate()` en el backend y `load_p12()` en el motor. |
| DUP-7 | `path.join(process.cwd(),'uploads')` en `signature.service.ts:25`, `archive-renewal.service.ts:21`, `data-subject.service.ts:21`, `cron.service.ts:58,237`, `revocation.service.ts:145,148,176`, `utils/filename.utils.ts:6` y `document.service.ts:13` | La comprobación de `..` solo está en 3 de esos sitios. | B-M | B | Un `resolveUploadPath(rel)` que valide. |
| DUP-8 | `signer-slots.ts` ↔ `frontend/features/signatures/signers.ts`; `evidence-level.ts` ↔ `biometrics/evidence.ts`; `template-fields.ts` ↔ `fields.ts`; `consent-decision.ts` ↔ `consent.ts`; `biometric-binding.ts` ↔ `binding.ts` ↔ `escrow.py:224-252,285-309` | Reglas de negocio copiadas a mano en 2 o 3 lenguajes. Ya hay una divergencia: sin campos, `deriveSlots` da `required: true` en el frontend (`signers.ts:60`) y `false` en el backend (`signer-slots.ts:83`). Solo AAD y `evidenceLine` tienen test de paridad. | M | M | Paquete `shared/` (TypeScript) para backend y tablet, y **vectores dorados en JSON** que lean los tests de los tres lados. |
| DUP-9 | `biometric-binding.ts:49-51` / `archive-renewal.service.ts:23`; `biometric-binding.ts:68-72` / `agent-installer.service.ts:73-76`; `agent-key.service.ts:12-14` / `api-key.service.ts:24`; `access().then(true)` en 5 sitios | Ayudas de hash y de sistema de archivos repetidas. | B | B | `utils/hash.ts` y `utils/fs.ts`. |
| DUP-10 | Frontend: axios en crudo en `DepartmentLogin.tsx:43,52,69,98`, `SuperAdminLogin.tsx:40,82` y `SuperAdminTenantsView.tsx:17-20` (token puesto a mano) | Se saltan los interceptores. `API_BASE=''` se concatena en unas 20 llamadas. | M | B | Un solo cliente, más una instancia pública sin sesión. |
| DUP-11 | `errorOf` en `ApiIntegrationSettings.tsx:35`, `DataSubjectRights.tsx:17`, `DeviceInventory.tsx:18` y `TwoFactorSettings.tsx:13`; `alert()` en `AuditLogViewer.tsx:118,121` | Ya existe `lib/api-error.ts:7`. | B | B | Usar `apiErrorMessage`. |
| DUP-12 | `AuditLogList.tsx:53-86` vs `useSignedDocuments.ts:102-129` | `getOperatorInfo`, el filtrado y las listas únicas están copiados. Además, dos «registros» que confunden: uno reconstruye operaciones a partir de los documentos y el otro es la auditoría real con cadena de hash. | M | M | Retirar `AuditLogList` o extraer `useDocumentHistory`. |
| DUP-13 | `ProfessionalLogin.tsx:160-190` vs `PinVerification.tsx:111-158`; TOTP en `ProfessionalLogin.tsx:73-79` vs `SuperAdminLogin.tsx:55-60` | Teclado de PIN y gestión de TOTP duplicados. `global-settings` se pide 4 veces y `/api/settings` 3. | M | B | `<PinPad>` y `useGlobalSettings()`. |
| DUP-14 | `DocumentOverlayLayer.tsx:11-37` vs `TemplatePdfCanvas.tsx:17-47` vs `fields.ts:31-46`; etiquetas de rol en `UserAccessDenied.tsx`, `UserTable.tsx` y `UserForm.tsx` | Tipos y etiquetas duplicados. | M | B | Un solo `TemplateField`. |
| DUP-15 | 800 px / `Math.min(w-32,600)` en `DocumentEditor.tsx:251`, `DocumentOverlayLayer.tsx:97-98`, `TemplatePdfCanvas.tsx:160`, `useDocumentEditor.ts:276` y `main.py` (escala) | Geometría de las firmas sincronizada a mano entre la tablet y el motor. | M | M | Constantes compartidas y un test de contrato. |
| DUP-16 | `nginx-proxy.conf:51-60` vs `frontend-tablet/nginx.conf:14-18,24-28,37-52` | CSP y cabeceras repetidas 3 veces; proxies `/api` y `/socket.io` innecesarios en el nginx del frontend. | B-M | B | Un solo punto de cabeceras. |
| DUP-17 | `main.py:961-967,1143-1148,1110-1125,1151-1158,1202-1206,1340` | Límite de tamaño y construcción de la respuesta PDF repetidos. | B | B | `read_upload()` y `pdf_response()`. |
| DUP-18 | `e2e-tests/tests/auth.setup.ts:10-34` vs `helpers/session.ts:22-38`; `API_BASE` en 4 specs; PDF en base64 en `clinical-flow.spec.ts:21` y `full-signature-cycle.spec.ts:26` | Duplicación en los E2E (ya existe `tests/dummy.pdf`). | B | B | Usar los helpers y la variable de entorno. |

### 3.5 Código spaghetti y acoplamiento

| ID | Ubicación | Descripción | I | R | Propuesta |
|---|---|---|---|---|---|
| SPA-1 | `services/signature.service.ts:65-410` | `processSignature`: unas 345 líneas y 12 parámetros posicionales (6 de ellos `unknown`). Mezcla cerrojos, E/S, criptografía, evidencias, firmantes, motor, transacción y textos. Tiene fallbacks a los que nunca se llega (`?? 'UNKNOWN'` en `:317,352,374,385`). | M | **A** | Objeto `SignInput` validado con zod, y tres fases: `prepareSignature` (pura), `sealWithEngine` y `persistSignature`. **Solo con tests previos** (ver §6). |
| SPA-2 | `python-pdf-engine/main.py` (1366 líneas); `flatten_pdf` `:897-1125`; `evidence_lines` `:466-596`; `seal_pdf_with_status` `:784-844` | Monolito con estado global mutable (`ENGINE_API_KEY`, `pades_signer`, `TSA_POLICY`, `:50-54`) que los tests sustituyen con `patch`. | M | M | Dividirlo en `app.py`, `models.py`, `render/{elements,verification,evidence}.py`, `sealing/{signer,pades}.py`, `routes/*` y `http_utils.py`, con la configuración en `app.state`. |
| SPA-3 | `DocumentEditor.tsx` (555 líneas; modales en línea `:494-552`; barra con 5 ramas `:333-420`); `useDocumentEditor.ts` (407 líneas, 40 valores devueltos `:361-406`) | Interfaz, estado y llamadas mezclados en el flujo crítico, sin tests. | M | A | Extraer `useRejection`, `useSignerIdentities`, `useSignatureSubmit` y los diálogos, **después** de escribir tests. |
| SPA-4 | `App.tsx:81-120,178-183,189-275` | No hay router: navegación con `switch`, llamada de claim y generación de `tabletId` en App, y una llamada a la API dentro del JSX. No hay *lazy loading*. | M | M | Router mínimo, `useClaimDocument()` y AuthContext. |
| SPA-5 | localStorage: unas 15 claves en unos 20 archivos; bus de eventos en `window` (`useDepartments.ts:48`, `useUserManagement.ts:42`); `Settings.tsx:35-47` deduce el rol pidiendo todos los usuarios | Estado global implícito. | M | M | `sessionStore` tipado y AuthContext. |
| SPA-6 | Backend: tres estilos (`modules/documents`; controller + service; lógica en rutas: `api-v1.routes.ts`, `settings.routes.ts`, `user.routes.ts`, `superadmin.routes.ts`, `device.routes.ts`, `data-subject.routes.ts`) | Lógica de negocio dispersa, y controladores que usan Prisma directamente (settings, template, device, superadmin, audit). | M | M | Converger en `modules/<dominio>/{routes,controller,service,repository}` poco a poco. |
| SPA-7 | `lib/prisma.ts:2` importa de `middlewares/tenant-filter.ts`; `data-subject.service.ts:6` importa todo `cron.service` (y `node-cron`) solo por `retentionYears`; `template.controller.ts:11` importa constantes de dominio de `cron.service` | Capas invertidas. No hay ciclos de importación en ejecución. | B | B | Mover a `lib/` y a `constants.ts`. |
| SPA-8 | `middlewares/tenant-filter.ts:10-60` | La red de seguridad por departamento usa `prisma.$use` (obsoleto en Prisma 5 y eliminado en 6). No cubre `Device`, `ApiKey`, `Webhook` ni `WebhookDelivery`, ni las acciones `upsert`/`groupBy`. Hoy no es explotable, porque todos pasan el tenantId explícito. | M | M | `$extends({query})`, completar modelos y acciones, y un test por modelo. |
| SPA-9 | Estado de módulo: `webhook.service.ts:172-173,256`; `siem.service.ts:61-66`; `audit.service.ts:107-108,128`; `device-registry.service.ts:25` (Map sin límite) | Asume un solo proceso (documentado en `audit.service.ts:103-106`). | B (M si hay réplicas) | B | Documentarlo; limitar `statusCache`. |

### 3.6 Eficiencia y rendimiento

| ID | Ubicación | Descripción | I | R | Propuesta |
|---|---|---|---|---|---|
| EFI-1 | `document.repository.ts:15-25` | Ver SEC-2: la carga de la bandeja y del registro crece sin límite. | A | M | Paginación y `select`. |
| EFI-2 | `signature.service.ts:131,187,193,214,323-344`; `evidence-sheet.ts:132`; `biometric-key.service.ts:133,148,157`; `tsa.service.ts:124` | Profesional consultado 2 veces, clave activa 2 veces y PDF leído 2 veces. Hay 3 consultas independientes en serie y un `create` en bucle dentro de la transacción. | B-M | B | `Promise.all`, `createMany` y reutilizar el buffer. |
| EFI-3 | `document.service.ts:40,140-146,169-174`; `api-v1.routes.ts:154,165,183`; `device.controller.ts:12-23` | Doble lectura del documento y consultas independientes en serie. | B | B | Pasar la entidad ya cargada. |
| EFI-4 | `DocumentEditor.tsx:37-40` vs `TemplatePdfCanvas.tsx:9-12` | El worker de pdf.js se configura dos veces con archivos distintos (se empaquetan los dos). `pdfjs-dist` no está declarado. Todo el panel de administración y el editor se cargan también en modo quiosco (`App.tsx:5-17`). | M | B | Un único `lib/pdf.ts`, `React.lazy` y declarar `pdfjs-dist`. |
| EFI-5 | `DocumentCard.tsx:43` → `expiration.ts:36-43`; `useDocuments.ts:66,123-131`; `TenantContext.tsx:16-34`; `HandoffScreens.tsx:110`; `index.css:148-150` | Un `setInterval` por tarjeta, doble fetch al iniciar sesión, *cache-buster* innecesario, contexto sin memoizar, el PDF se vuelve a analizar en la lupa y hay `transition` global. | B-M | B | Un único reloj compartido, `useMemo`/`useCallback` y quitar la regla global. |
| EFI-6 | `public/sw.js:87-114` | *Network-first* para cualquier GET de cualquier origen, incluido el worker `.mjs` (contradice `nginx.conf:20-22`). Fuente de Google Fonts externa (`index.css:2`) en una instalación on-premise. | B-M | M | *Cache-first* para assets con hash, solo mismo origen, fuentes autoalojadas. |
| EFI-7 | `main.py:661-672,711-730` | Configuración y raíces de confianza leídas en cada sellado (ver INT-5). | B | B | Cargarlas al arrancar. |
| EFI-8 | `webhook.service.ts:238-245` | Entrega secuencial (ver INT-6). | M | B | Concurrencia limitada. |

### 3.7 Inconsistencias y configuración

| ID | Ubicación | Descripción | I | R | Propuesta |
|---|---|---|---|---|---|
| CFG-1 ✔ | `docker-compose.yml` (lista blanca de `environment`) | Variables que el código lee pero que **no llegan al contenedor**: `RETENTION_YEARS` (`cron.service.ts:206`, plazo legal), `DISPLAY_TIMEZONE` (`template-fields.ts:118`, `revocation.service.ts:76`), `DEVICE_TOKEN_TTL` (`device-token.service.ts:36`), `LOGIN_RATE_LIMIT_MAX`, `SUPERADMIN_LOGIN_RATE_LIMIT_MAX`, `TELEMETRY_RATE_LIMIT_MAX`, `LICENSE_CHECK_INTERVAL_MS`, `PDF_TEXT_*` y `SIEM_APP_NAME`. Los documentos se contradicen sobre la retención (EIPD: 4 años; PLAN_EVOLUCION: 5). | A | B | Añadirlas al compose y a `.env.example`, y unificar la documentación. |
| CFG-2 | `.env.example` | Le faltan `ENGINE_CERT_DIR`, `TSA_POLICY`, `LOG_LEVEL`, `CUPS_SERVER`, `LOCK_TIMEOUT_MINUTES`, `BIOMETRIC_*`, `DEFAULT_TENANT_PASSWORD`, `INITIAL_IT_PIN` y `SUPERADMIN_*`. `ENABLE_TSA=true` con el comentario «Air-Gapped default» (`:28-29`) choca con el compose (`:120`) y `setup-install.sh:39`, que usan `false`. `ENGINE_CERT_PASSWORD` (`:53`) induce a error, porque en Docker es un secreto. | M | B | Generar `.env.example` como única fuente de verdad. |
| CFG-3 | Unas 47 lecturas de `process.env` en servicios y unas 25 más en app, rutas y middlewares; `config.ts` solo exporta los secretos JWT; `dotenv.config` se ejecuta dos veces (`config.ts:4`, `lib/logger.ts:6`); `STANDALONE_MODE` se lee en `app.ts:36` y en `lib/prisma.ts:7` | Configuración dispersa, sin validar al arrancar. | M | B | `config.ts` tipado con zod, validado al inicio. |
| CFG-4 | Errores: `AppError` vs `Object.assign(new Error(),{statusCode})` (`tenant.service.ts` ×8, `tsa.service.ts` ×8, `signature.service.ts:28,101`, `biometric-key.service.ts:58`, `document.repository.ts:55`) vs `res.status().json` directo vs `apiError` en la v1 | Cinco estilos. Sin `code`, la API v1 devuelve `BAD_REQUEST` genérico (`api-v1.routes.ts:205`). | B-M | B | Solo `AppError` + `next(err)`, con un `asyncHandler`. |
| CFG-5 | Zod solo en audit, api-v1 y `document.schema.ts`. Sin validación en `device.controller.ts:40-44`, `settings.controller.ts:116-139` (el nombre y el logo se sirven en público), `superadmin.controller.ts:173-195` y `template.controller.ts:14-18` | Validación de entrada desigual. | M | B | Esquema por endpoint y middleware `validate()`. |
| CFG-6 | Servicios como clases estáticas, como singletons y como módulos de funciones; 11 archivos de servicio sin el sufijo `.service`; `SignatureSyncService.ts` en PascalCase; `lib/` y `utils/` a la vez | Convenciones mezcladas. | B | B | Elegir un estilo para el código nuevo. |
| CFG-7 | El producto aparece como «FirmaClínica», «Clinical-Print-Air» (`DepartmentLogin.tsx:207`, `SignedDocumentsList.tsx:61`) y «Clinical Print & Sign» (`sw.js:2`); comentarios en inglés y en castellano | Marca y lenguaje inconsistentes. | B | B | Un único nombre en `constants`. |
| CFG-8 | i18n del firmante: castellano fijo en `HandoffScreens.tsx:57,104,107,117` y `DocumentEditor.tsx:150,230,287,322,545-549`; `speak()` siempre en `es-ES` (`speech.ts:40`) | El firmante que elige catalán o inglés ve y oye castellano. | M | B | Pasar esos textos por `i18n.ts` y el idioma a `speak()`. |
| CFG-9 | `index.css:33` desactiva el modo oscuro (633 clases `dark:` sin efecto); animaciones `fadeIn`/`slideUp` y tokens `brand-50…800`, `surface-base`, `shadow-soft` sin definir | CSS que no se aplica. | M | B | Decidir sobre el modo oscuro y definir o quitar los tokens. |
| CFG-10 | Node 20 (fin de soporte el 30-04-2026) en `backend/Dockerfile:2,22`, `frontend-tablet/Dockerfile:2`, `ci.yml:24` y los targets de pkg; sin `engines` ni `.nvmrc`; e2e con `@types/node ^26` | Runtime fuera de soporte. | M-A | M | Node 22 LTS en todo el proyecto, y declarar `engines`. |
| CFG-11 | `README.md:80,85` | `ENGINE_API_KEY=dev-engine-key` tiene 14 caracteres y el motor exige 32 (`engine_config.py:50-51`): siguiendo el README, el motor aborta. | B | — | Corregir el README. |
| CFG-12 | `tools/biometric-escrow/requirements.txt:3-6` | Versiones sin fijar (`>=`), aunque el comentario dice «las mismas que el motor». `pytest` aparece como dependencia de ejecución. En el motor faltan `asn1crypto` y `pyhanko_certvalidator`, que se importan directamente (`main.py:721,736`), y no hay `requirements-dev.txt`. | M | B | Fijar versiones y separar las de desarrollo. |
| CFG-13 | `.gitattributes` | Solo cubre `*.sh`; `start_poc_windows.bat` está en LF. | B | B | `*.bat text eol=crlf`. |
| CFG-14 | `frontend-tablet/Dockerfile:7,9` (sin `.dockerignore`, `npm install` sin `--legacy-peer-deps`); `backend/Dockerfile:4,10` | `COPY . .` copia el `node_modules` del host; `npm install` en lugar de `npm ci`; imágenes `nginx:alpine` sin versión fija. | M | B | `.dockerignore`, `npm ci` y fijar versiones. |
| CFG-15 | `backend/package.json:11` | `seed:demo` usa sintaxis POSIX y falla en Windows, la plataforma de desarrollo. | B | B | `cross-env` o una variable dentro de `seed.ts`. |

### 3.8 CI y tests de extremo a extremo

| ID | Ubicación | Descripción | I | R | Propuesta |
|---|---|---|---|---|---|
| CI-1 ✔ | `ci.yml:125,128,159-163`; `backend/src/lib/prisma.ts:7-18`; `server.ts:41` | El job E2E no puede pasar: migra y siembra `e2e.db`, pero el modo standalone fuerza `prisma/dev.db`. Además no hay `license.key`. | A | B | Quitar `STANDALONE_MODE` o usar `dev.db`; licencia de CI con un par de claves de prueba. |
| CI-2 | `ci.yml` | No se ejecutan: lint ni tests de `windows-agent` (`package.json:7` hace `exit 1`), compilación del SDK (TS y .NET), shellcheck, `docker compose build`, `verify-containers.sh`, integración del motor ni `npm audit` de `e2e-tests` y `scripts`. | M | B | Añadir esos jobs. |
| CI-3 | `python-pdf-engine/docker-compose.test.yml:27`; `tests/integration/test_integration.py:106,141,150` | Compose de integración roto: `DEFAULT_CERT_PASSWORD` no se lee, falta `ENGINE_API_KEY`, `documentId` es incorrecto y espera un 500 que ya no se produce. | M | B | Rehacerlo o eliminarlo. |
| CI-4 | `e2e-tests/tests/full-signature-cycle.spec.ts:15,17-20,98-99` | `finalCheck` no tiene aserción: no comprueba COMPLETED ni el sello. Hay un `beforeAll` vacío y una variable `doctorToken` sin usar. | M | B | Añadir aserciones sobre el estado y `X-Seal-Info`. |
| CI-5 | `python-pdf-engine/tests/test_main.py:158,174` | Envían `documentId`, que el motor ignora: el test pasa por la razón equivocada. | B | B | Cambiarlo a `document_id`. |

---

## 4. Código eliminable

### 4.1 Seguro de eliminar

| Elemento | Ubicación | Nota |
|---|---|---|
| Stub `pdf-engine.service.ts` | `backend/src/services/pdf-engine.service.ts` | Antes, cambiar `signature.service.ts:4` para que importe de `../types/signature`. |
| `verifyDeviceToken` | `device-token.service.ts:64-66` | Sin referencias. |
| `DEVICE_KINDS` | `device-registry.service.ts:19` | Sin referencias. |
| `SocketService.getIO` | `socket.service.ts:29-34` | Sin referencias. |
| `app.set('io', io)` | `backend/src/server.ts:32` | Nadie llama a `app.get('io')`. |
| Fallbacks inalcanzables `?? 'UNKNOWN'` | `signature.service.ts:317,352,374,385` | La línea 100 ya lo garantiza. |
| Wrappers `handleError` | `user.controller.ts:40`; `global-user.controller.ts:7` | Usar `sendError`. |
| Fallback `'sistemas'` | `document.routes.ts:37`; `template.routes.ts:15` | Inalcanzable tras `resolveTenant`. |
| `DEFAULT_SLUG` | `bootstrap/initial-data.ts:21` | Ya existe `DEFAULT_TENANT_SLUG`. |
| Import duplicado de user.service | `routes/user.routes.ts:8` | |
| `DocumentService.getDownloadPath` | `document.service.ts:140-142` | Solo tiene un uso interno. |
| Comentario obsoleto | `lib/tenant-context.ts:10-11` | Menciona un `getTenantId()` que no existe. |
| `@types/bcryptjs`, `@types/node-cron`, `@types/pdf-parse` | `backend/package.json:49,56,57` | Las versiones actuales traen sus propios tipos; comprobarlo con `tsc` después. |
| `export` innecesarios | webhook (`validateWebhookUrl`, `validateEvents`, `MAX_ATTEMPTS`), `api-key.validateScopes`, `agent-installer` (`InstallerError`, `AGENT_EXE_NAME`), `cron.PENDING_EXPIRATION_HOURS`, `evidence-policy.normalizeJustification`, `template-fields.parseTemplateFields`, y en `app.ts`: `JSON_LIMIT_*`, `LICENSE_READ_ONLY_MESSAGE`, `allowedOrigins` | Basta con dejar de exportarlos. |
| `utils/logger.ts` (frontend, entero) | `frontend-tablet/src/utils/logger.ts` | No lo importa nadie. Junto con él: la tabla `offline_logs` (`lib/db.ts:47-59,66,78,95`) y la rama `sync-telemetry` de `sw.js:122-124,196-254`. |
| Assets de la plantilla de Vite | `public/icons.svg`, `src/assets/vite.svg` | Cambiar `index.html:5` (`/vite.svg`, hoy da 404) a `/favicon.svg`. |
| Tipos sin uso | `types/index.ts:123-128` (`Tenant`), `:148` (`QueueItem`), `User.pin` (`:145`, `UserManagement.tsx:13`) | |
| Cabecera `X-Operator-Id` y `operatorId` en el claim | `lib/api.ts:27-30`; `App.tsx:105-106` | El backend ya no los lee. |
| Evento `tenant-changed` | `TenantProfileManagement.tsx:39` | No tiene ningún listener. |
| `onAdminUnlock`/`onDoubleClick` | `KioskLayout.tsx:12,38`; `App.tsx:289` | Siempre vale `undefined`. |
| `if` vacío y botón «Carpeta Local» | `App.tsx:139-142`; `SignedDocumentsList.tsx:60-65` | |
| Comentarios obsoletos | `sw.js:8-11`, `db.ts:3-8`, `DocumentCard.tsx:52` | |
| `seal_pdf`, variable `header` y `scale` repetido | `main.py:870-872`, `:138`, `:187` | |
| Cabeceras `X-Document-Id`, `X-Processed-At` y `Content-Disposition` | `main.py:1114-1116,1155` | Nadie las lee. |
| `DEFAULT_CERT_PASSWORD` | `python-pdf-engine/docker-compose.test.yml:27` | |
| `scripts/setup-tenant.js` | — | Sin referencias. Escribe `JWT_SECRET` en claro y variables que nadie lee. |
| `scripts/simulate_windows_agent.js` + `scripts/package.json` + lockfile | — | No envía `X-Local-Agent-Token`, así que siempre recibe 401. Alternativa: reescribirlo. |
| Proxies `/api` y `/socket.io` | `frontend-tablet/nginx.conf:37-52` | El proxy principal ya enruta esas rutas. |
| Restos en los E2E | base64 en `clinical-flow.spec.ts:19-23` y `full-signature-cycle.spec.ts:24-28`; `beforeAll` vacío; `doctorToken`; boilerplate comentado de `playwright.config.ts` | |

### 4.2 DUDOSO (no eliminar sin confirmarlo)

| Elemento | Ubicación | Por qué es dudoso |
|---|---|---|
| `POST /api/pdf/sign` | `main.py:1127-1158` | Ningún componente del repositorio lo llama, solo los tests. Puede usarlo algo externo o un script manual. |
| POST/PUT/DELETE `/api/superadmin/tenants` | `superadmin.routes.ts` | El frontend solo usa GET; los usa un test y podrían llamarse desde scripts. Mejor corregirlos (SEC-1) que borrarlos. |
| Modelo `GlobalTemplate` + `getGlobalTemplates` + ruta | `schema.prisma`; `superadmin.controller.ts:240-248`; `superadmin.routes.ts:52` | Nada escribe en esa tabla ni llama a la ruta, pero la pestaña «Plantillas Globales» (placeholder) sugiere trabajo pendiente. Borrarlo exige una migración. |
| `BiometricKeyService.decrypt`, `getServerKey`, `hasServerPrivateKey` | `biometric-key.service.ts:118-125,268-285` | Solo los usan los tests. Si se confirma que nadie descifra en el servidor (para eso está el custodio), quitarlos reduce superficie de ataque, porque hoy la clave privada se carga en memoria (`:104-109`). |
| `formatSyslog` | `siem.service.ts:40-41` | Dice «exportada para los tests», pero ningún test la importa. |
| `pages/admin/AuditLogList.tsx` | — | Es funcionalidad visible (`App.tsx:230-236`): retirarla es una decisión de producto. |
| `conflictMutations` | `lib/db.ts`, `sw.js` | No la lee nadie, pero contiene firmas rechazadas: mejor añadir una interfaz que borrarla. |
| Placeholders de SuperAdmin | `SuperAdminTenantsView.tsx:49-55,91-93`; `SuperAdminLayout.tsx:33-41,67-71` | El backend ya tiene las rutas: probablemente sea trabajo pendiente. |
| Generación de `tabletId` en el cliente | `App.tsx:88-92` | El backend la acepta como fallback para tablets emparejadas antes de H-2 (`document.controller.ts:80`). |
| `TSA_POLICY` del motor | `main.py:54`; `engine_config.py:122-144` | El backend siempre envía la suya; solo importa para `/sign` o para llamadas directas. |
| `X-Evidence-Pages` | `main.py:1118` | Solo lo usan los tests. |
| `python-dotenv` | `python-pdf-engine/requirements.txt:16` | No se importa, pero está fijada «por pip-audit»: volver a auditar antes de quitarla. |
| `smtp_pass` en `SECRET_SETTING_KEYS` | `settings-security.ts:22` | Se mantiene a propósito por filas antiguas. |
| `DocumentIntelligenceService.workerSource` | `document-intelligence.service.ts:59` | Estático mutable, punto de inyección para tests. |
| Exports usados solo por tests | `VERIFICATION_CODE_RE`, `setLicenseStatusForTests`, `hashNonce`, `keyIdOf`, `describeExpiry`, `isValidSpanishId`, `parseIdentity`, `getTsaPolicy`, `resolvePrintTarget`, `classifyEvidence`, `computeStats`… | El `export` es necesario para los tests. |
| `start_poc_windows.bat`, `start_poc_mac.sh`, `build:exe` | raíz; `backend/package.json:12` | Hoy rotos: no pasan `AGENT_KEY`, el de Mac no migra y no hay licencia. Aun así se citan en la guía de IT y en el plan. |
| `LOCAL_AGENT_SECRET` y `STANDALONE_MODE`/`/api/tenants/default` en el agente | `agent.js:49,53-70` | Alias heredado; la ruta la usan el agente y los E2E. |
| `.agents/coinbase-DESIGN.md` | — | 487 líneas de guía de marca de un tercero (un exchange de criptomonedas). Ninguna herramienta lo referencia; solo hay comentarios «estilo Coinbase». Conviene retirarlo para no imitar una marca ajena. |
| `.agents/AGENTS.md` | — | Está fuera de la raíz: quizá las herramientas no lo lean. |
| Dependencias que parecen sin uso pero **sí se usan** | `pdf-parse` (vía `require.resolve`), `node-machine-id` (licencia), `pdf-lib` (solo tests, correcto como dependencia de desarrollo), `prisma` en dependencies (lo usa el CMD del Dockerfile) | **No eliminar.** Declarar `ts-node`, que hoy llega de forma transitiva. |

---

## 5. Plan de refactorización por fases

Ordenado de menor riesgo y mayor beneficio a mayor riesgo. Cada fase es un PR independiente que se verifica con la suite existente más los tests que se indican.

> **Estado (2026-11-27):** fases 0 a 7, 9 y 10 hechas y la 8 en lo principal, incluido SEC-9 (resuelto con un aviso visible). Detalle en el §7.

**Fase 0: red de seguridad (solo tests, sin cambios de código).** Escribir los tests del §6.1 que cubren las zonas de las fases 3 a 6. *Verificación:* fallan donde hay fallos conocidos (ROB-1, ROB-2, ROB-3, ROB-5, ROB-11); el resto, en verde.

**Fase 1: correcciones puntuales de alto impacto (riesgo bajo, 1-10 líneas cada una).**
- SEC-1: `select` sin `password` en SuperAdmin.
- SEC-4: fallar en cerrado en `device-auth.ts:32`.
- ROB-3: el `unlink` del cron.
- ROB-11: quitar la doble auditoría.
- ROB-12: etiqueta TOTP.
- ROB-5: temporizador de inactividad.
- ROB-6: `useMemo` en TemplateBuilder.
- ROB-10: autorización del PDF de la plantilla.
- SEC-9: `ENGINE_DEV_CERT` en producción.
- SEC-13/SEC-14: permisos y comillas en los scripts.
- CFG-11: README.

*Verificación:* los tests de la fase 0 pasan a verde.

**Fase 2: limpieza de código muerto seguro (§4.1).** Sin cambios de comportamiento. *Verificación:* `tsc --noEmit`, lint, jest, vitest, pytest y `vite build`.

**Fase 3: robustez de procesos de fondo y largo plazo.**
- ROB-1: renovación B-LTA.
- ROB-2: `check_pades` del custodio, con un PDF B-LTA real en el test.
- ROB-4: `deleteTenant`.
- ROB-19: archivos huérfanos.

*Verificación:* tests de la fase 0 de `archive-renewal`, `escrow` y `deleteTenant`.

**Fase 4: configuración y despliegue.**
- CFG-1/CFG-2: variables en el compose y en `.env.example`.
- CFG-3: `config.ts` tipado y validado al arrancar.
- INT-5: `EngineSettings` en el motor.
- CI-1/CI-2/CI-3: arreglar el E2E y añadir jobs.
- CFG-10: Node 22.
- CFG-12/CFG-14: dependencias y Dockerfiles.

*Verificación:* el CI verde, incluido el E2E manual, y `docker compose build`.

**Fase 5: cliente único del motor (INT-1, INT-2, INT-3) y helpers comunes (DUP-6, DUP-7, DUP-9).** Encapsula, sin cambiar la lógica de firma. *Verificación:* `h5-h7-engine-client`, `m1`, `m2`, `l7` y un test nuevo de `mapEngineError`.

**Fase 6: autenticación unificada (DUP-1, DUP-3, SEC-3).** Riesgo alto, pero la cobertura de tests es muy buena (f5-h1, e2, m5, c4, c1, h6). *Verificación:* toda la suite de seguridad, más un test nuevo de socket de SuperAdmin sin TOTP.

**Fase 7: API y datos.**
- SEC-2/EFI-1: paginación y `select` en documentos, ajustando el frontend.
- DUP-2: CRUD de departamentos.
- DUP-4/DUP-5: subida común.
- CFG-4/CFG-5: errores y validación con zod.

*Verificación:* `l1-l4`, `d1-d2`, `c4`, y un test de que la respuesta no incluye `encryptedVector`.

**Fase 8: frontend, sesión y cola offline.**
- ROB-7/SEC-5: reenvío desde la página, cifrado de IndexedDB y pantalla de conflictos.
- ROB-8/ROB-9/SPA-5: `sessionStore` y AuthContext.
- DUP-10, DUP-11, DUP-13: cliente HTTP, errores y PIN.

*Verificación:* tests nuevos de la cola offline y prueba manual en un iPad (Safari).

**Fase 9: reglas compartidas (DUP-8, DUP-15).** Primero, vectores dorados en JSON compartidos por los tres lados; después, el paquete `shared/`. *Verificación:* los tests de paridad.

**Fase 10: descomposición de las funciones-dios (riesgo alto, solo con la fase 0 hecha).**
- SPA-1: `processSignature`.
- SPA-2: `main.py` en módulos.
- SPA-3: `DocumentEditor` y `useDocumentEditor`.
- SPA-4: router y *lazy loading* (EFI-4).

Un PR por pieza. *Verificación:* toda la suite, más un E2E de firma completo con aserción sobre el sello.

**Fase 11 (opcional): convergencia estructural** (SPA-6, SPA-8, CFG-6 a CFG-9). De forma oportunista, al tocar cada dominio.

---

## 6. Estado de los tests

### Qué está cubierto

- **Backend: 60 archivos jest**, con una BD SQLite temporal por archivo, sobre todo en `src/__tests__/security/`. Cubren:
  - autenticación: `checkRole`, impersonación, cambio obligatorio de secreto, TOTP y revocación de sesión;
  - aislamiento entre departamentos, CORS, cabeceras, límites de tamaño, errores, logger y requestId;
  - auditoría encadenada, licencia y health, certificados (`l7`, `m1`), telemetría y verificación pública (`a6`);
  - API v1 y webhooks (`d1-d2`), derechos ARCO (`f3`), SIEM (a través de audit) y renovación B-LTA (`e5`, 3 casos);
  - plantillas, documentos y firma por HTTP (a2-b5, h3, f5-h2).
  - El único test unitario dentro de `services/__tests__` es el de `biometric-key`.
- **Frontend: 16 archivos Vitest.** Funciones puras de firma (capture, evidence, binding, signers, fields, handoff, consent), `crypto`, interceptores de `api.ts`, `notify`, `pin`, `verification`, `useDocuments` y un caso de `SignatureSyncService` (el envío online).
- **Motor: pytest.** `flatten` (caso feliz, errores, vector, evidencias, rechazo, QR/CSV, autenticación, certificado, políticas de TSA), `validate-cert`, `revocation-form`, `renew` (caso feliz y 409), `/sign` (401, 503 y TSA), los helpers, `seal_pdf_with_status` (B-LTA, caída a B-T), `engine_config` y `engine_logging`.
- **Custodio: pytest.** Shamir, `recover`, parte dañada, AAD, `compute_stats`, `run_decrypt` y los códigos de salida.
- **E2E: unas 15 pruebas Playwright, de ejecución manual.** Login, quiosco y PIN, subida con la clave del agente, ciclo de firma, panel de IT, health e `install.bat`. **Hoy el job falla** (CI-1).

### Qué no está cubierto

- **Backend:**
  - `processSignature` como unidad: siempre se prueba con `TsaService` mockeado.
  - `archive-renewal` con un archivo ausente, una caducidad `null` o una tanda bloqueada.
  - Fallo del `unlink` del cron.
  - Caso de éxito de `deleteTenant` y del DELETE de SuperAdmin.
  - `/api/devices/mappings`.
  - `GET /api/templates/:id/download`.
  - Número de entradas de auditoría al cancelar por la v1.
  - `tenant-filter` con los modelos que no cubre.
  - Fallo de BD en `requireDeviceOrUser`.
  - Socket de SuperAdmin sin TOTP.
  - Transporte TCP del SIEM.
  - Concurrencia de webhooks.
- **Frontend:**
  - `useDocumentEditor`, `handleConfirm`, `useIdleTimer`, `useHandoff`, `useBiometricCanvas`, `useTemplateEditor`.
  - Toda la ruta offline: encolado, `useNetworkSync`, `sw.js` y conflictos.
  - Login con TOTP y cambio forzado de secreto.
  - Ningún test de componente.
- **Motor:**
  - `flatten` con 413, archivo vacío, MIME no válido, PDF corrupto, excepción dentro de `inject_*` o elementos que no son objeto.
  - `renew` con un PDF sin firmas, TSA caída o 413.
  - `/sign` con éxito.
  - `TSA_URL` sin https.
  - Raíces de confianza en DER o inexistentes.
  - `ENGINE_DEV_CERT` en producción.
- **Custodio:** `check_pades` con un PDF realmente firmado (en particular B-LTA, ROB-2), `inspect`, la CLI de `generate`/`split-existing` y la AAD manipulada.
- **Sin ninguna cobertura:** el agente de Windows, la compilación del SDK, Docker/nginx, `backup.sh`/`restore.sh` y la integración del motor con la TSA (rota, CI-3).

### 6.1 Tests que hay que escribir ANTES de refactorizar

| Antes de… | Tests |
|---|---|
| Fase 1 (ROB-5, ROB-6) | `useIdleTimer`: vence aunque el componente se vuelva a renderizar con un `onTimeout` nuevo. `TemplateBuilder`: las ediciones sobreviven a un nuevo render del padre. |
| Fase 1 (ROB-3, ROB-11) | Cron con `unlink` que lanza EACCES: no audita el borrado y conserva la ruta. Cancelación por la v1: exactamente una entrada `DOCUMENT_CANCELLED`. |
| Fase 3 | `renewDueArchiveTimestamps`: un archivo ausente no bloquea el resto; una caducidad `null` conserva la fecha anterior. Custodio: `check_pades` con un PDF B-T y otro B-LTA generados por el motor. `deleteTenant`: audita y borra los archivos. |
| Fase 5 | Test de contrato del cliente del motor: URL y cabecera, timeout → 504, 401 → 502 con mensaje, 422/503 tal cual, respuesta que no es PDF → error. |
| Fase 6 | Matriz por middleware (usuario, SuperAdmin, dispositivo, socket) × {token caducado, cuenta borrada, `mustChangeSecret`, TOTP pendiente, TOTP desactivado con el 2FA obligatorio}. Debe dar el mismo resultado en todos los puntos de entrada. |
| Fase 7 | La respuesta de `GET /api/documents` y `GET /api/superadmin/tenants` no contiene `encryptedVector`, `signNonceHash` ni `password`; paginación estable. |
| Fase 8 | `SignatureSyncService` offline: encola, reenvía al volver la red sin `SyncManager`, envía un 409 a conflictos, mueve y borra de forma atómica, y purga al cerrar sesión. |
| Fase 9 | Vectores dorados en JSON (firmantes, campos, evidencias, AAD, consentimiento) que lean jest, Vitest y pytest del custodio. |
| Fase 10 (`processSignature`) | Test de caracterización por HTTP con el motor **real** en modo de certificado de desarrollo, o un doble grabado. Debe cubrir firma simple, varios firmantes, rechazo con justificación, revocación y biometría N2, comparando la auditoría, el estado y las cabeceras del motor. |
| Fase 10 (`main.py`) | Respuestas de referencia (*snapshots*) de `/flatten` y `/renew` (texto extraído, número de páginas, firmas embebidas y su cobertura) para comprobar que la división en módulos no cambia la salida. |
| Fase 10 (`DocumentEditor`) | Pruebas de componente del flujo: firmar todos los campos → confirmar → POST; rechazo con justificación; traspaso al firmante y devolución; inactividad. |
| E2E | Aserción real en `full-signature-cycle.spec.ts:98-99` (estado COMPLETED y `X-Seal-Info`) y arreglar el job (CI-1) para que el E2E sirva de red de seguridad de la fase 10. |

---

## 7. Registro de ejecución

### Fases 0 y 1 (2026-11-27)

**Tests nuevos (fase 0).** Cada uno se ha comprobado en rojo con el código anterior y en verde con la corrección.

| Archivo | Cubre | Sin la corrección |
|---|---|---|
| `backend/src/__tests__/security/aud-fase1.test.ts` | SEC-1, SEC-4, ROB-3 (EACCES y ENOENT), ROB-11, ROB-12 | 5 de 6 fallan (el caso ENOENT ya funcionaba) |
| `frontend-tablet/src/__tests__/aud-fase1.test.ts` | ROB-5 (×2), ROB-6 (×3) | 2 de 5 fallan (los demás fijan el comportamiento que no debe cambiar) |
| `backend/src/__tests__/security/m11-containers.test.ts` (2 casos nuevos) | SEC-13, SEC-14 | Necesitan `bash`: solo se ejecutan en el CI de Linux |

**Correcciones (fase 1).**

| ID | Cambio |
|---|---|
| SEC-1 | `superadmin.controller.ts`: `TENANT_PUBLIC_SELECT` en GET, POST y PUT de `/api/superadmin/tenants` (sin `password`). |
| SEC-4 | `device-auth.ts`: si falla la consulta del inventario, responde 503 `DEVICE_CHECK_UNAVAILABLE` en vez de dejar pasar la tablet. |
| ROB-3 | `cron.service.ts`: solo se ignora ENOENT. Con otro error, el documento sigue en MARKING_FOR_DELETION, no se audita y se reintenta. |
| ROB-11 | `api-v1.routes.ts`, `document.service.ts`, `document.repository.ts`: el texto de auditoría se pasa a `softDelete` y desaparece la segunda entrada. |
| ROB-12 | `user.routes.ts`: etiqueta TOTP `operador@departamento`. |
| ROB-5 | `useIdleTimer.ts`: `onTimeout` se guarda en un ref y deja de ser dependencia de `resetTimer`. |
| ROB-6 | `useTemplateEditor.ts`: resetea solo al cambiar `viewMode` o `templateId`. `TemplateBuilder.tsx`: valores iniciales memoizados y `JSON.parse` protegido (`initialEditorData`). |
| ROB-10 | `TemplatePdfCanvas.tsx`: el PDF base de la plantilla se descarga con `api` (con sesión) y se pasa como Blob a react-pdf. **Sin test automático**: comprobar a mano editando una plantilla con PDF. |
| SEC-13 | `setup-install.sh`: no regenera secretos existentes (`write_secret_once`), y el `chmod 755` se aplica solo a carpetas. |
| SEC-14 | `scripts/migrate-secrets.sh`: quita las comillas que envuelven el valor y los `\r` (CRLF). |
| CFG-11 | `README.md`: clave del motor de ejemplo de 32 caracteres o más. |
| SEC-9 | Ver el apartado siguiente. |

**Verificación local** (Windows, Node 20.19.0 portátil, Python 3.11):
- **Backend.** `tsc` y `typecheck:tests` sin errores; `lint` sin errores (los 34 avisos ya existían). En jest, 542 tests pasan.
  - Fallan los mismos 14 tests que en el código original, todos dependientes de POSIX (permisos 0600/0700, `bash`, `lp`).
  - También falla el caso nuevo de SEC-14, por la misma razón (no hay `bash`).
  - `m7-limits` falló una vez con la máquina cargada y pasa en aislado (dependiente de tiempos).
- **Frontend.** `tsc` y `lint` sin errores; `vite build` correcto; vitest 100 de 101. El fallo (`verification.test.ts`, `SubtleCrypto.digest` en jsdom) también se da en el código original. Con el paralelismo por defecto, vitest da timeouts al arrancar los workers en esta máquina: se ejecutó con `--maxWorkers=2`.
- **Motor.** pytest, 132 tests en verde (sin cambios en el motor).
- **Pendiente:** el CI de Linux (tests de `bash`) y una prueba manual de ROB-10.

### SEC-9: aviso de certificado de pruebas (2026-11-27)

El motor sigue aceptando `ENGINE_DEV_CERT=true` en producción (lo usa el modo demo), pero el hecho deja de ser silencioso:

| Capa | Cambio |
|---|---|
| Motor | `engine_config.uses_dev_cert()`; `main.DEV_CERT_ACTIVE`. `/health` devuelve `dev_cert`. `X-Seal-Info` lleva `testCertificate: true` solo si el PDF se selló con el certificado de pruebas del motor (no con el del departamento). |
| Backend | `parseSealInfo` lee `testCertificate` (solo un `true` explícito), que queda en `Document.sealJson` y en `/api/verify`. `DOCUMENT_SIGNED` añade la marca `TEST_CERTIFICATE_MARK`. `/api/health` pasa a 207 «degradado» mientras el motor use ese certificado (lo ve la monitorización). `/api/health/details` añade `sealing: { testCertificate, testCertificateDocuments }`: el recuento es por departamento y sigue contando aunque el motor ya tenga un certificado real. |
| Frontend | `TestCertificateBanner` (en `AppLayout`, panel de IT): aviso rojo fijo mientras se selle así o haya documentos del departamento afectados. Lógica en `lib/sealing-status.ts`. |

**Tests:**
- Motor: 4 nuevos (`test_verification.py` ×3, `test_security.py` ×1) y 1 ajustado.
- Backend: `a6-verification` (marca en el documento, la auditoría y `/api/verify`; parseo tolerante) y `f5-b1-b2-health-license` (207, detalle y recuento por departamento).
- Frontend: `sealing-status.test.ts` (4 casos).

**Sin cubrir:**
- La página pública `/verificar` no muestra todavía `testCertificate` (el dato ya llega en la respuesta).
- La auditoría no tiene búsqueda de texto: los documentos afectados se identifican por la marca en la descripción de `DOCUMENT_SIGNED` o en la exportación.

### Fase 3: procesos de fondo (2026-11-27)

| ID | Cambio | Tests (rojo antes → verde después) |
|---|---|---|
| ROB-1 | `archive-renewal.service.ts`: un documento que falla (archivo ausente, huella distinta) ya no corta la tanda; se sigue con el resto hasta `limit` renovaciones o `limit` × 10 documentos revisados. Tras 3 fallos seguidos del motor (caído o 5xx) se aplaza el resto. Sin caducidad nueva se conserva la anterior. El PDF se sustituye **después** del commit (si falla, se deshace la huella). | `e5-archive-renewal.test.ts`: 3 casos nuevos (4 fallos con el código anterior) |
| ROB-2 | `escrow.py` `check_pades`: valida la primera `/Sig` y admite después solo actualizaciones de archivo (`modification_level` NONE o LTA_UPDATES), y comprueba cada `/DocTimeStamp`. Antes, todo PDF B-LTA o renovado salía «FALLO». | `tools/biometric-escrow/tests/test_check_pades.py`: 5 casos con PDF realmente sellados (B-T, B-LTA, manipulado, anotación posterior, sin firma). El B-LTA falla con el código anterior. |
| ROB-4 | `TenantService.deleteTenant`: cuenta los documentos y guarda la huella final de la cadena antes de borrar, mueve `uploads/<id>` y el `.p12` a `uploads/_deleted/<id>-<fecha>/` (no los borra: plazos de conservación) y registra `TENANT_DELETED` en la auditoría global. SuperAdmin usa ahora esta misma baja, así que ya no puede borrar el departamento por defecto. | `aud-fase3.test.ts` (2) |
| ROB-19 | `template.controller.ts`: si la plantilla no llega a crearse se borra el PDF subido, y al eliminarla se borra su PDF base. | `aud-fase3.test.ts` (2) |

**Verificación:**
- Backend: jest con 552 tests en verde. Fallan solo los 15 previos propios de Windows (POSIX y `bash`). `tsc` y lint sin errores.
- Custodio: 25 tests de pytest en verde, ejecutados con el entorno virtual del motor.

**Pendiente:**
- `uploads/_deleted/` no se purga sola: IT debe vaciarla cuando venzan los plazos de conservación.
- La cuarentena no está documentada todavía en la guía de IT.

### Fase 4 (parcial): configuración y despliegue (2026-11-27)

| ID | Cambio |
|---|---|
| CFG-1 | `docker-compose.yml` pasa al backend `RETENTION_YEARS`, `DISPLAY_TIMEZONE`, `DEVICE_TOKEN_TTL`, los tres límites de peticiones, `PDF_TEXT_*` y `SIEM_APP_NAME`, con los valores por defecto del código. Test nuevo en `m11-containers.test.ts`: toda `process.env.X` del backend tiene que aparecer en el compose, salvo una lista explícita de variables internas. Falla con el compose anterior. |
| CFG-2 | `.env.example`: `ENABLE_TSA=false` (como el compose y el instalador), `TSA_POLICY`, `ENGINE_CERT_DIR`, la contraseña del certificado como secreto y no en el `.env`, y las secciones de conservación, límites, impresión, log y credenciales iniciales. `setup-install.sh` escribe `ENGINE_CERT_DIR` (con NAS apuntaba a la carpeta local). |
| CI-1 | Job E2E: `DATABASE_URL=file:./dev.db` (la que usa el modo standalone) y una licencia efímera firmada en el runner. El backend acepta `LICENSE_PUBLIC_KEY_PATH` **solo** si `NODE_ENV` no es `production` (la imagen Docker lo es). Test en `f5-b1-b2-health-license.test.ts`. |
| CI-3 | `python-pdf-engine/docker-compose.test.yml`: `ENGINE_API_KEY`, certificado de pruebas, TSA DigiCert por toxiproxy con `TSA_POLICY=strict`; sin `DEFAULT_CERT_PASSWORD` ni `version`. `tests/integration`: cabecera `X-Engine-Key`, `document_id`, y la latencia en el proxy de la TSA que se usa, esperando 503. |
| CFG-12 | Custodio: versiones exactas iguales a las del motor y `pytest` en `requirements-dev.txt` (CI y README actualizados). Motor: `asn1crypto` y `pyhanko-certvalidator` declarados. |
| CFG-14 / SEC-16 | `frontend-tablet/.dockerignore` nuevo; `npm ci` en los Dockerfiles del frontend (con `--legacy-peer-deps`, como el CI) y del backend; `backend/.dockerignore` excluye `keys-dev`, `downloads`, `license.key` y `coverage`. |

**Verificación local:**
- Los tests de backend afectados pasan, salvo los 3 de `bash` ya conocidos.
- Custodio: 25 tests en verde con las versiones fijadas.
- Los tres YAML editados se parsean correctamente.

**Sin verificar** (requieren Docker o GitHub Actions): el job E2E, `docker compose build` con los Dockerfiles nuevos y la integración con toxiproxy.

**Quedan de la fase 4:**
- CFG-3: `config.ts` validado con zod.
- INT-5: `EngineSettings` del motor.
- CFG-10: Node 22.
- CI-2: jobs para el agente, el SDK, shellcheck y `docker build`.

### Fase 4 (resto): validación al arrancar, Node 22 y CI (2026-11-27)

| ID | Cambio |
|---|---|
| INT-5 | Motor: `engine_config.load_settings()` valida `ENABLE_TSA`, `TSA_URL` (solo HTTPS), `PADES_LEVEL`, `PADES_ALLOW_FETCHING` y `PADES_TRUST_ROOTS_FILE` al arrancar; un valor inválido aborta. Antes: 500 en cada petición, o paso a B-T sin avisar. Las raíces de confianza se cachean por archivo y fecha de modificación (antes se releían en cada sellado). 6 tests en `test_security.py`. |
| CI-3 (corrección) | El compose de integración usaba `TSA_URL=http://…`, que el motor rechaza (error del commit anterior). Ahora usa https, y toxiproxy reenvía el puerto 443 sin tocar el TLS. |
| CFG-3 | Backend: `lib/env-schema.ts` (zod) valida al arrancar las variables opcionales: enteros y rangos, booleanos `true`/`false`, enumerados, URL del motor, zona horaria IANA y formato de `DEVICE_TOKEN_TTL`. `config.ts` aborta listando cada variable mal escrita. Antes, por ejemplo, `ADMIN_2FA_REQUIRED=True` dejaba el 2FA desactivado sin avisar. `cfg3-env-schema.test.ts` (13 tests, incluido que los valores por defecto del compose son válidos). La lectura de las variables seguía repartida por el código; T-00.7a (2026-11-28) la centralizó: el esquema pasó a `config-schema.ts`, el código lee `config` y `.env.example` se genera del esquema. |
| CFG-10 | Node 22: Dockerfiles, CI (`NODE_VERSION`), targets de pkg (`node22-*`), `engines` (`>=22.12`) en backend, frontend, agente y e2e, `.nvmrc`, README y guías. `@types/node` del backend sigue en la 20. |
| CI-2 | Jobs nuevos: agente Windows (`npm test` = comprobación de sintaxis, y `npm audit`), SDK (tipos TypeScript y `dotnet build`), shellcheck (solo errores) y `docker compose build`. |

**Verificación local:**
- Backend: 567 tests en verde; solo fallan los 15 propios de Windows. Lint sin errores.
- Motor: 142 tests en verde.
- Tipos del SDK TypeScript y sintaxis del agente, correctos. El YAML del CI se parsea (9 jobs).

**Sin verificar aquí:**
- Node 22: las pruebas locales se ejecutaron con Node 20.19.
- shellcheck, `dotnet build`, `docker compose build` y el job E2E. Se verán en el primer CI.

### Fase 5: cliente único del motor (2026-11-27)

| ID | Cambio |
|---|---|
| INT-1 | `lib/engine-client.ts`: `engineUrl()` (una sola URL por defecto, sin barra final), `engineFetch()` (clave `X-Engine-Key`, tiempo máximo con `AbortSignal.timeout`, `EngineUnreachableError` de tipo `timeout` o `network`) y `ENGINE_TIMEOUTS` (15 s, 3 s para health y 60 s para renovación). Las cinco llamadas (`tsa.service` ×2, `revocation`, `archive-renewal`, `health`) lo usan, y no queda ningún `fetch` al motor fuera de él. Cada servicio conserva su traducción de errores. El health envía ahora también la clave y usa la misma URL por defecto (`localhost:8000`; en Docker la fija el compose). |
| INT-2 (parcial) | El stub `pdf-engine.service.ts` se ha eliminado (fase 2). `TsaService` conserva su nombre: renombrarlo afecta a unos 12 `jest.mock` y no aporta comportamiento. |
| INT-3 | Se valida lo que devuelve el motor: el PDF sellado y el formulario de revocación tienen que empezar por `%PDF` (si no, 502 y no se guarda), y la respuesta de `validate-cert` tiene que tener la forma de `CertificateInfo` (`parseCertificateInfo`). |

Tests: `aud-fase5.test.ts` (5).

### Fase 2: código muerto (2026-11-27)

Eliminado:
- **Backend:** `services/pdf-engine.service.ts`; `verifyDeviceToken`; `DEVICE_KINDS`; `SocketService.getIO`; `app.set('io')`; los envoltorios `handleError`; el import duplicado de `user.service`; `DEFAULT_SLUG` (sustituido por `DEFAULT_TENANT_SLUG`). El fallback `'sistemas'` de los dos multer ahora rechaza la subida si falta el departamento, en lugar de guardarla en una carpeta que nadie veía.
- **Frontend:** `utils/logger.ts`, la tabla `offline_logs` (Dexie versión 5 la borra en las tablets existentes) y la sincronización de telemetría de `sw.js`; `public/icons.svg` y `assets/vite.svg` (`index.html` apunta a `/favicon.svg`, antes daba 404); los tipos `Tenant` y `QueueItem`; la cabecera `X-Operator-Id`; el evento `tenant-changed`; `onAdminUnlock`; el `if` vacío de `App.tsx`.
- **Motor:** `seal_pdf` y las cabeceras `X-Document-Id` y `X-Processed-At`.
- **Scripts:** `setup-tenant.js`, `simulate_windows_agent.js` y su `package.json` y lockfile (README actualizado).

No eliminado, por coste frente a beneficio o por necesitar `npm install`:
- `@types/bcryptjs`, `@types/node-cron` y `@types/pdf-parse`.
- Los `export` innecesarios.
- Los fallbacks `?? 'UNKNOWN'` de `processSignature` (fase 10).
- Los proxies del nginx del frontend.
- Los restos de los E2E.
- El botón «Carpeta Local».
- `User.pin`.

**Verificación:**
- Backend: `tsc` y lint sin errores; jest con 567 tests en verde y los 15 fallos previos de Windows.
- Frontend: `tsc`, lint y `vite build` correctos; vitest 104 de 105 (el fallo previo de `verification.test.ts`).
- Motor: 142 tests en verde.

**Nota:** en la ejecución completa, `l7-tsa-certificate` y `aud-fase3` fallaron una vez (5 tests). Comparten `backend/uploads/certs` y, en Windows, un renombrado mientras otro proceso escribe en la misma carpeta falla. En serie pasan los 17 tests. No afecta a Linux (CI).

### Fase 6: autenticación unificada (2026-11-27)

`lib/auth-session.ts` reúne las reglas que usan `checkRole`, `requireGlobalAdmin`, `requireSuperAdmin`, `requireDeviceOrUser` y el socket:
- verificación de tokens (emisor y audiencia en un solo sitio);
- `tokenVersion`;
- secreto pendiente de cambio (H-1);
- 2FA obligatorio (E2).

Excepciones explícitas por ruta: `allowPendingSecretChange` y `allowTotpEnrollment`, ya no mezcladas.

Divergencias corregidas:
- **SEC-3:** el socket exige TOTP al SuperAdmin que impersona.
- **Nuevo:** `requireDeviceOrUser` aceptaba un token de SuperAdmin impersonando solo por su firma; ahora la cuenta debe existir y cumplir las reglas.

Tests: `aud-fase6.test.ts` (8; 3 fallaban antes). Todas las suites de autenticación existentes pasan sin cambios.

### Fase 7: API y datos (2026-11-27)

| ID | Cambio |
|---|---|
| SEC-2 / EFI-1 | `GET /api/documents`: `select` explícito, sin `encryptedVector`, `signNonceHash`, `evidenceJson` ni `sealJson`, y plantilla limitada a lo que usa el editor. Paginado: `limit` 200 por defecto y 500 como máximo, cursor por id y cabecera `X-Next-Cursor`; la respuesta sigue siendo una lista. Se valida el estado. Frontend: el histórico tiene «Cargar más»; la bandeja y el registro de operaciones piden 500. |
| DUP-2 | IT global y SuperAdmin usan `TenantService` para crear y modificar departamentos, con las mismas reglas: nombre, código, contraseña de 10 caracteres o más, el departamento por defecto no cambia de código ni se desactiva, y auditoría global `TENANT_CHANGED`. `TENANT_PUBLIC_SELECT` se mueve al servicio. |
| DUP-4 / DUP-5 | `lib/uploads.ts`: una sola configuración de multer para documentos, plantillas y API v1. La API v1 ya no importa de otro archivo de rutas. |
| CFG-5 (parcial) | `PUT /api/settings/tenant-profile` valida el nombre y el logo: URL http(s) o imagen PNG/JPEG/WebP en línea; nunca SVG. Ambos se sirven sin sesión. |

Tests: `aud-fase7.test.ts` (6).

**No incluido:**
- La orquestación de la subida de la API v1 sigue aparte (campos propios).
- CFG-4 (unificar errores con `AppError` en todo el código) y CFG-5 en el resto de endpoints.

**Fallo previo detectado:** el histórico espera `auditLogs` en cada documento y el backend nunca los envía, así que la columna «operador» muestra siempre «Ninguno».

### Fase 8: frontend, sesión y cola offline (2026-11-27)

| ID | Cambio |
|---|---|
| ROB-7 | Las firmas guardadas sin conexión se envían también **sin Background Sync** (Safari/iPadOS, Firefox): la página pide al service worker la misma sincronización (`postMessage`) al volver la conexión, al volver a primer plano, al abrir la aplicación y cada minuto mientras haya pendientes. El service worker no ejecuta dos sincronizaciones a la vez, así que una firma no se envía dos veces. La firma se guarda también si hay wifi pero el servidor no responde o devuelve 502/503/504 (antes se perdía). Mover a conflictos y quitar de la cola es ahora una sola transacción. Los conflictos se muestran en un aviso (`SyncConflictBanner`, en los dos layouts), y el aviso de que el profesional debe volver a iniciar sesión ya se muestra. |
| SEC-5 (parcial) | Los conflictos ya no guardan la firma (imágenes, DNI de los firmantes) ni los tokens: solo el documento y el motivo. La versión 6 de Dexie limpia los existentes. **No se cifra la cola de pendientes:** la clave tendría que estar en la misma IndexedDB para que el service worker reenvíe sin sesión abierta, así que no protegería frente a quien ya tiene acceso al origen. La cola es de corta duración (se vacía al enviarse o al cerrar sesión). |
| ROB-8 | Un 401 con sesión de profesional cierra solo esa sesión: la tablet sigue emparejada (antes había que volver a introducir la contraseña del departamento) y vuelve a `/` en lugar de a `/login`, que no existía. Sin sesión de profesional, desempareja. Las claves de sesión están ahora en `lib/session.ts`. |
| ROB-9 | `SuperAdminLayout` recibe el cierre de sesión de `App`: con su propia instancia de `useAuth`, cerrar sesión no actualizaba la aplicación. |
| Fallo previo | La columna «operador» del histórico: el listado incluye los eventos `DOCUMENT_LOCKED/SIGNED/CANCELLED` con el tipo, el operador y la fecha, sin la descripción. |

**Tests:**
- `signature-sync.test.ts`: 5 casos nuevos (encolar sin respuesta o con 503, no encolar ante 4xx, sin red).
- `api.test.ts`: 401 con y sin sesión de profesional.
- `aud-fase7.test.ts`: operador sin la descripción.

**No incluido** (fase 8 restante, de menor impacto):
- DUP-10, DUP-11 y DUP-13: un solo cliente HTTP, `errorOf` copiado, teclado de PIN duplicado y `global-settings` pedido 4 veces.
- El `AuthContext` y el `sessionStore` completos (SPA-5).

**Sin verificar:** el reenvío en un iPad real. La lógica del service worker no tiene test automático.

**Nota:** en esta máquina, vitest es estable con `--pool=threads`.

### Restos y pendientes sueltos (2026-11-27)

| ID | Cambio |
|---|---|
| INT-8 | Agente: `AGENT_CA_FILE` (PEM) para confiar en la CA del hospital o en el certificado autofirmado. Guía de IT actualizada. |
| INT-9 | Agente: la subida tiene 120 s de margen (`UPLOAD_TIMEOUT_MS`; antes 10 s y el reintento duplicaba). Un 429 o un 408 ya no envían el documento a `errores` y se respeta `Retry-After`. Lo ya subido que no se pudo mover queda en `.subidos.json` y no se vuelve a subir. No se pisan archivos en `procesados` ni en `errores`. Sin `AGENT_KEY` no arranca. La URL de subida se deriva de `API_BASE_URL`. Hay registro de los errores del vigilante. La lógica está en `agent-lib.js` con 6 tests (`node:test`). **Riesgo residual:** sin idempotencia en el servidor, una respuesta perdida tras más de 120 s aún podría duplicar. Una huella permanente bloquearía para siempre volver a imprimir un PDF idéntico tras cancelarlo. |
| SEC-12 | `nginx-verify-public.conf.example`: la verificación pública escucha en su propio puerto (8443, `default_server`) y el cortafuegos debe reenviar Internet solo a ese puerto, nunca al 443 interno. Guía de IT actualizada. |
| SEC-9 | `/verificar` muestra «sellado con un CERTIFICADO DE PRUEBAS: sin validez legal». **Pendiente de decisión:** que el aviso del panel de IT se pueda dar por revisado. |
| DUP-10/11/13 (parcial) | `errorOf` copiado en 4 paneles → `apiErrorMessage`; `SuperAdminTenantsView` usa el cliente común; `useGlobalSettings` (una petición compartida; antes en 4 sitios). **No incluido:** el teclado de PIN duplicado ni los logins con axios directo. |
| CFG-5 (restos) | Inventario de puestos (tipos y longitudes) y palabras clave de plantilla (texto, como máximo 50, de 100 caracteres; antes un valor que no era texto daba 500). `aud-restos.test.ts` (2). **No incluido:** CFG-4 en todo el código ni la orquestación de la API v1. |
| Dependencias | `@types/node` a la versión 22; fuera `@types/bcryptjs`, `@types/node-cron` y `@types/pdf-parse`. |
| Avisos del CI | `<param name="http">` del SDK de .NET. Los `any` de los tests se dejan. |
| Documentación | La cuarentena `uploads/_deleted/` en la guía de IT. |

**Verificación:**
- Backend: 589 tests en verde y los 15 fallos previos de Windows.
- Frontend: 110 de 111 (el fallo previo); compilación correcta.
- Agente: 6 de 6.

### Fase 9: reglas compartidas (2026-11-27)

| ID | Cambio |
|---|---|
| DUP-8 | `shared/contract-vectors.json`: constantes (roles, tipos de campo y de documento, límites de motivo y justificación, umbrales N2, prefijo de la AAD) y vectores dorados (DNI/NIE, línea y nivel de evidencia, AAD del vector biométrico, hash de las firmas, firmantes de la plantilla). Los leen tres tests: `backend/src/__tests__/security/shared-contract.test.ts`, `frontend-tablet/src/__tests__/shared-contract.test.ts` (con `import.meta.glob`, así `tsc` en la imagen Docker no necesita el archivo) y `tools/biometric-escrow/tests/test_shared_contract.py`. No apareció ninguna divergencia oculta. La única diferencia, una plantilla sin campos de firma, es intencionada y queda codificada en los vectores. |
| DUP-15 | `frontend-tablet/src/features/signatures/geometry.ts` (`TEMPLATE_CANVAS_WIDTH`, `pdfDisplayWidth`) en `DocumentEditor`, `DocumentOverlayLayer` y `TemplatePdfCanvas`. `TEMPLATE_CANVAS_WIDTH` en `python-pdf-engine/main.py`. Contrato en `geometry`, con un test en la tablet y otro en el motor (este se omite si `shared/` no existe). |

**No incluido:** un paquete `shared/` con código común. Los vectores ya detectan cualquier divergencia, y un paquete común exigiría cambiar la compilación de las imágenes Docker. Queda para la fase 11.

**Verificación:**
- Tests de contrato: backend 20, tablet 21 y custodio 10.
- Motor: 143.
- Frontend: 131 de 132 (el fallo previo); tsc, lint y compilación correctos.

### Restos de código (2026-11-27)

| ID | Cambio |
|---|---|
| DUP-13 | `components/auth/PinPad.tsx`: indicadores y teclado del PIN, compartidos por `ProfessionalLogin` y `PinVerification` (cada uno conserva su aspecto con `variant`). |
| DUP-10 | `publicApi` en `lib/api.ts`: cliente sin sesión para la lista pública de departamentos, los logins de departamento y de superadmin, y su cambio de contraseña. Ya no hay `axios` directo en los componentes. |
| CFG-4 | Los 37 `Object.assign(new Error(), { statusCode })` de los servicios pasan a `AppError`. Los estados no cambian. La API v1 da un código según el estado (`NOT_FOUND`, `CONFLICT`, `FORBIDDEN`…), y no el `ERROR` o `BAD_REQUEST` genérico. |
| API v1 | La subida usa `DocumentService.processUpload` (el mismo camino que el agente y el panel), con `externalId`, datos del paciente y autor como parámetros. |
| SPA-5 | `sessionStore` tipado en `lib/session.ts`: las 9 claves de sesión, sin nombres escritos a mano en 17 archivos y tolerante a un localStorage no disponible. El bus `admin-refresh` en `window` pasa a `lib/admin-refresh.ts`. `Settings` toma el rol de la sesión; antes pedía la lista entera de usuarios. Test: `session-store.test.ts` (4). |
| Tests | Fuera los `any` y `require` de los tests del backend (16 archivos): el lint del backend queda sin avisos. |

**No incluido:** un `AuthContext` de React. El estado del profesional sigue en `useAuth` y se lee del `sessionStore`; pasarlo a un contexto toca el enrutado, y queda para la fase 10.

**Verificación:**
- Backend: 608 tests en verde; fallan los 15 previos de Windows. h6-sockets falló una vez con la suite completa (temporización) y pasa ejecutado solo.
- Frontend: 135 de 136 (el fallo previo); tsc, lint y compilación correctos.

### Fase 10a: motor PDF (2026-11-27)

- `python-pdf-engine/main.py` pasa de 1365 a unas 800 líneas:
  - `pdf_stamps.py` (dibujo de campos, pie de auditoría y código de verificación con QR);
  - `pdf_evidence.py` (hoja de evidencias y marca de consentimiento denegado).
- `main.py` reexporta sus nombres, así que los tests y el resto del código no cambian.
- `flatten_pdf` queda como una secuencia de pasos con nombre: `parse_elements`, `read_pdf_upload`, `check_pages`, `inject_elements`, `stamp_pages`, `embed_attachment` y `serialize_visual`. Mismo orden de validaciones y mismos códigos de error. Test: `test_flatten_steps.py` (4).
- **No incluido:** el sellado PAdES sigue en `main.py`. Los tests sustituyen `main.pades_signer`, `main._sign` y `main.build_timestamper`; moverlo obligaría a cambiar esos tests.

**Verificación:** motor 147 tests (los 143 de antes sin tocar).

### Fase 10b: `processSignature` (2026-11-27)

`SignatureService.processSignature` tenía unas 340 líneas en un solo método. Ahora delega en funciones con nombre del mismo archivo:
- `loadSignableDocument`: estado, quién reclamó, tablet y versión;
- `originalPdfPath`;
- `checkBiometricBinding` (A2/A5);
- `writeSignedPdf`;
- dentro de la transacción, `markOriginalRevoked` (B5), `createSignatureSlots` (B1) y `appendSecondaryAudit` (B4, A3 y L7).

No cambian el orden de las comprobaciones, los mensajes, los códigos ni lo que se escribe en BD y auditoría. Los tests de caracterización son las 18 suites que firman por HTTP (A2–A6, B1–B5, H3, H5/H7, L7, M7, M9a, F5, F7).

**Verificación:** backend 609 tests en verde; solo los 15 fallos previos de Windows, idénticos a los de la ejecución de referencia.

### Fase 10c: tablet (2026-11-27)

| Cambio | Detalle |
|---|---|
| Editor de firma | `DocumentEditor.tsx` pasa de 556 a 173 líneas y `useDocumentEditor.ts` de 407 a 136, sin cambiar las props, la interfaz ni el orden de validación. Se reparten en 8 subcomponentes (`EditorHeader`, `PdfPageView`, `FallbackSignatureZone`, `SignerProgressChips`, `EditorActionBar`, `EditorDialogs`, `HandoffStage` y `EditorOverlays`) y 6 hooks (`useReadAloud`, `useSignatureCanvases`, `useConsentRejection`, `useSignerTurns`, `useSignatureSubmit` y `useEditorIdle`). Las reglas puras van a `editorRules.ts` y `signaturePayload.ts`, con tests (19). |
| AuthContext (SPA-5) | `contexts/AuthContext.tsx` (`AuthProvider` y `useSession`) envuelve `useAuth`; App y Configuración leen la sesión de ahí. |
| App.tsx | El reclamo de documentos (PIN en quiosco, identidad de la tablet, nonce A2) pasa a `features/documents/hooks/useClaimDocument.ts`; sin `axios` directo. |
| Carga diferida | Plantillas, firmados, registro, configuración y panel de superadmin se descargan al abrirlos (`lib/lazy-view.tsx`). Sin red muestran un aviso en lugar de romper la aplicación. **El editor de firma se sigue cargando al inicio**: el service worker solo guarda lo ya descargado, y la firma tiene que funcionar sin conexión. Tests: `aud-fase10c.test.tsx` (5). |

**Verificación:** frontend 158 de 159 (el fallo previo); tsc, lint y compilación correctos.

### Prueba local tras la fase 10 (2026-11-27)

Prueba manual en el entorno de desarrollo (Vite, backend y motor reiniciado con el código de la 10a), en el navegador integrado.

**Funciona:**
- logins de departamento, IT y profesional, con PIN incorrecto y correcto;
- el `PinPad` en sus dos variantes;
- las pantallas de administración se cargan al abrirlas;
- Configuración ve el rol desde `useSession`;
- editor de plantillas con PDF base, a 800 px (ROB-10);
- firma completa en línea: traspaso al paciente, identificación, devolución con PIN y firma del profesional. El PDF sellado tiene la hoja de evidencias, los adjuntos, el CSV en el pie y las firmas donde marca la geometría compartida (60 px × 595/800 = 45 pt);
- firma sin conexión: queda en la cola y el servidor la acepta al reenviarla, con el vector biométrico vinculado.

**Fallos encontrados (ya existían antes de la refactorización) y corregidos:**

| ID | Fallo | Corrección |
|---|---|---|
| ROB-11 | En la pantalla «Documento Firmado» seguía activo el temporizador de inactividad: a los 65 s liberaba la reserva. Con una firma en la cola sin conexión, el servidor la rechazaba (409) al reenviarla y había que repetirla. | `useEditorIdle(…, submitted)`: con la firma enviada o encolada, la inactividad cierra el editor sin liberar la reserva. Test: `editor-idle.test.ts` (2). Comprobado: tras 75 s sin actividad, la firma de la cola se acepta. |
| DEV-1 | En desarrollo, Vite no reenviaba `/socket.io` al backend: el tiempo real nunca conectaba y se veía «Sin conexión». | Proxy `/socket.io` con `ws` en `vite.config.ts`. |

**Sin verificar:** el reenvío automático por el service worker. El navegador integrado no permite registrar service workers y ningún E2E lo cubre; queda para la prueba en el iPad.

### Fase 11a: fallos y seguridad (2026-11-27)

| ID | Cambio |
|---|---|
| CFG-8 | El firmante que elige catalán o inglés ya oye la lectura en voz alta en su idioma (`speechLang`: es-ES, ca-ES, en-GB). Antes la voz era siempre `es-ES`. También pasan por `i18n.ts`: la pantalla de devolución, la vista ampliada (botones, página, «Cargando…»), el aviso de inactividad con la tablet en sus manos y el aviso de página sin texto. Lo que solo ve el profesional sigue en castellano. Test: `signer-language.test.ts` (5). |
| SPA-8 | La red de seguridad por departamento pasa de `prisma.$use` (obsoleto en Prisma 5 y eliminado en Prisma 6) a una extensión de consultas (`lib/tenant-filter.ts`, `$extends`). Ahora cubre los 12 modelos con `tenantId`; antes faltaban `Device`, `ApiKey`, `Webhook` y `WebhookDelivery`. También cubre `upsert`, `groupBy` y las variantes `…AndReturn`, y respeta el `tenantId` de una clave única compuesta (el perfil global vive en el departamento por defecto). Tipos `DbClient` y `DbTx` para el arranque y las transacciones; `prisma/seed.ts` usa el mismo cliente. Test: `spa8-tenant-filter.test.ts` (16), que incluye que todo modelo con `tenantId` del esquema esté cubierto. |
| SPA-7 | Ya no hay capas invertidas. `lib/prisma` dejó de importar de `middlewares/`. Los plazos de caducidad (`PENDING/MIN/MAX_EXPIRATION_HOURS`) y `retentionYears` pasan a `constants.ts`: el controlador de plantillas y `data-subject` ya no arrastran `cron.service` ni `node-cron`. |
| CFG-9 (parcial) | Definidos lo que se usaba sin existir: las animaciones `fadeIn` y `slideUp` (los diálogos aparecían de golpe), los colores `brand-50/100/200/300/800` y `surface-base`/`surface-subtle`, y `shadow-soft`. **Pendiente de decisión:** el modo oscuro, que sigue desactivado. |

**Verificación:**
- Backend: 625 tests en verde, con solo los 15 fallos previos de Windows; ninguno nuevo frente a la referencia.
- Frontend: 165 de 166 (el fallo previo); tsc, lint y compilación correctos. El CSS compilado incluye las animaciones y los colores nuevos.

### Fase 11b: decisiones del 2026-11-28

| ID | Decisión | Cambio |
|---|---|---|
| CFG-7 | Nombre del producto: **ClinicSign** | Sustituye «FirmaClínica», «Clinical-Print-Air» y «Clinical Print Sign» en todo lo visible (tablet, `/verificar`, hoja de evidencias y adjunto del PDF, título de la API v1, emisor del 2FA para las altas nuevas, agentes HTTP, instalador del agente, herramienta del custodio, scripts, SDK y documentación). `PRODUCT_NAME` en `backend/src/constants.ts` y `frontend-tablet/src/lib/brand.ts`. Segundo paso, también antes del piloto: los identificadores técnicos pasan a la misma raíz. JWT `clinicsign-auth` / `clinicsign-tablet` / `clinicsign-device` (invalida las sesiones y tokens de tablet anteriores), IndexedDB `ClinicSignDB` (la cola sin conexión anterior no se migra), formato `clinicsign-evidence`, `~/.clinicsign/keys` (solo sin `BIOMETRIC_KEYS_DIR`), `C:\\ClinicSign` en el agente, `SIEM_APP_NAME=clinicsign`, SDK `@clinicsign/api-client`, `ClinicSignClient` y proyecto .NET `ClinicSign.Client`. Tercer paso: fuera la abreviatura `cps`. Claves de API `clinicsign_<12 hex>_<43>`, cabeceras de webhooks `X-ClinicSign-Event/Delivery/Timestamp/Signature`, prefijos de cifrado `CLINICSIGN-BIO-v2` (vínculo del vector biométrico; vectores de `shared/contract-vectors.json` actualizados) y `clinicsign:v2:` (ajustes cifrados), cabecera de las partes de custodia `CLINICSIGN-BIOMETRIC-ESCROW-SHARE 1`, formato `clinicsign-biometric-capture`, contenedores y red `clinicsign-*`, variables `CLINICSIGN_PDF_*`, copias `clinicsign-datos-*`/`clinicsign-claves-*`, tipos de los SDK `ClinicSignDocument`, `ClinicSignApiError`/`ClinicSignApiException` y `ClinicSignWebhookVerifier`. Sin datos reales todavía, no hay migración: en una instalación de pruebas hay que volver a crear las claves de API, volver a subir el certificado (su contraseña cifrada deja de poder leerse) y no se pueden restaurar copias antiguas `cps-*` con `restore.sh`. Los informes de auditoría conservan el nombre de su fecha. |
| CFG-9 | Quitar el modo oscuro | Fuera las 590 clases `dark:` (49 archivos) y la variante que las desactivaba. CSS compilado de 77 a 65 KB sin cambiar ninguna regla del modo claro (comparados los selectores generados). Los tokens `surface-dark*` se quedan: se usan en el modo claro. |
| DUP-12 | Retirar la pantalla antigua | `AuditLogList` reconstruía el profesional a partir de los mismos eventos que muestra la auditoría encadenada. El botón flotante (solo IT) abre Configuración en la pestaña Auditoría (`initialTab`). |
| SEC-7 | PIN validado en el servidor | Ajuste del departamento `require_pin_signed_docs` (solo IT lo cambia; todas las tablets lo ven). Con él activo, descargar o eliminar un documento COMPLETED exige un token emitido hace menos de 120 s (`req.authenticatedAt`, el `iat`); si no, 403 `PIN_REQUIRED` y la tablet pide el PIN. Ni el PDF original de los pendientes (editor de firma) ni la cancelación de pendientes cambian. Tests: `sec7-signed-docs-pin` (8; 2 fallan sin la comprobación) y `signed-docs-pin` en la tablet (2). Probado en el navegador: diálogo del PIN y descarga 200 tras introducirlo. |
| SEC-9 | IT puede dar por revisado el aviso | `POST /api/health/test-certificate/ack` (IT) guarda la fecha en el ajuste interno `test_certificate_ack_at` y registra `TEST_CERTIFICATE_ACKNOWLEDGED`. `/api/health/details` cuenta solo los documentos sellados con el certificado de pruebas después del reconocimiento (y añade el total y la fecha): el aviso vuelve si se sella otro. Mientras el motor siga sellando así, el aviso no se puede cerrar. |

**Hallazgos de esta ronda:**
- El botón «Eliminar» de la lista de documentos firmados nunca funcionaba: `softDelete` solo cancela documentos PENDING o PROCESSING (409 en los demás), por el plazo de conservación. **Retirado** (decisión del 2026-11-28); el ajuste SEC-7 pasa a ser «Solicitar PIN al ver documentos firmados» y el borrado ya no comprueba el PIN.
- `h5-h7-engine-client` fallaba con el `backend/.env` de desarrollo que pide el README (dotenv lo leía en el proceso hijo). Corregido: se lanza desde una carpeta vacía.

**Verificación** (Linux, Node 22, Python 3.11):
- Backend: 660 tests en verde (también los que antes fallaban en Windows); `tsc`, `typecheck:tests` y lint sin avisos. `l7-tsa-certificate` falló una vez en una ejecución completa (la intermitencia ya conocida de `uploads/certs`) y pasó en las tres siguientes.
- Frontend: 169 de 169; tsc, lint y compilación correctos.
- Motor: 147. Custodio: 35. SDK TypeScript y .NET compilan. shellcheck sin errores.
- E2E (Playwright, motor y backend standalone): 15 de 15.
