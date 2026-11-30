# ClinicSign — Plan de remediación y robustez

Versión del 2026-11-29 · @Oriol · contrastada con el código de `main`

Para pasar de un MVP sólido a un producto hospitalario hay que cerrar 10 puntos débiles (PD-01 a PD-10) en 4 fases, precedidas de una fase −1 de preparación, ya cerrada. Las fases 0 y 1 (custodia biométrica, valor legal, PostgreSQL y PKI) son bloqueantes para cualquier despliegue con pacientes reales.

## Cómo leer este plan

Cada punto débil sigue la misma estructura:

- **Problema**: qué falla y por qué importa.
- **Solución propuesta**: la arquitectura objetivo y por qué es la adecuada frente a las alternativas.
- **Desfases con el código**: dónde la orden original no encaja con lo que ya existe. Estas notas mandan sobre la orden.
- **Tareas**: órdenes numeradas (T-xx.y) con archivos, pasos y criterios de aceptación. Bajo cada una, su **estado real** comprobado en el código el 2026-11-29: *Hecha*, *Parcial* (existe una base y falta lo que se indica), *Pendiente*, *Aplazada* (fuera de las fases actuales por decisión), *Descartada* (no se hará) o *Retirada* (se hizo y se quitó porque dejó de hacer falta).
- **Pruebas en CI**: qué tests deben existir y pasar.

El plan se escribió el 2026-11-28 a partir del README; esta versión lo contrasta con el código. El análisis detallado de PD-01 y PD-03 está en `docs/archivo/pd-01-recon.md` y `docs/archivo/pd-03-recon.md`, el registro de las tareas ya hechas en `docs/historial-tareas/` y la auditoría de partida en `docs/archivo/AUDITORIA.md`.

Forma de trabajar: cada tarea en una rama propia creada desde `main` y una PR que fusiona una persona. Las reglas del repositorio (definición de hecho, prohibiciones, estilo) están en `AGENTS.md`.

## Estado general (2026-11-29)

| Bloque | Fase | Hechas | Parciales | Pendientes | Aplazadas | Situación |
| --- | --- | --- | --- | --- | --- | --- |
| Preparación | −1 | 7 | 2 | 0 | 0 | Cerrada; quedan flecos (prueba de 1 h). |
| PD-01 | 0 | 7 | 0 | 0 | 0 | Cerrado: sin privada en el servidor, sobre v2 con `alg`, adjunto bajo el sello y ceremonia de claves. Pendiente aparte: Shamir con librería auditada. |
| PD-03 | 0 | 13 | 0 | 0 | 0 | Cerrado: B-LT por defecto, TSA de respaldo, sellado pendiente con reintentos, autovalidación y ampliación LTA con versiones. T-03.5 (HSM) descartada. T-03.7 (2026-11-30, ADR-0017): TSA con credenciales y raíces desde la pantalla de SuperAdmin; sin TSA se sella con aviso y sello posterior. |
| PD-02 | 1 | 7 | 0 | 0 | 0 | Cerrado. PostgreSQL 16 con RLS forzada y contexto por consulta (ADR-0011), copias con pg_dump y prueba de restauración, archivado WAL con pgBackRest y prueba de PITR (T-02.0 a T-02.5b; ADR-0012). T-02.4 (migración de datos) se retiró: no había ninguna instalación con datos que migrar. jsonb hecho (T-02.1d, migración 0004) y escalado horizontal preparado (T-02.6). |
| PD-05 | 1 | 4 | 9 | 0 | 0 | Subida robusta, CA de agentes, mTLS, panel, manifiesto firmado, actualizador, servicio WinSW y MSI escritos; falta probarlos en Windows con WiX/WinSW, en Docker y con bioPDF instalado (ADR-0015). |
| PD-06 | 1 | 3 | 1 | 0 | 1 | Certificado TLS como Docker secret, perfil intermediate de Mozilla con OCSP stapling, guía MDM y avisos de caducidad en el panel y el log; falta el correo SMTP. step-ca aplazado (fuera del piloto). |
| PD-09 | 1 | 4 | 0 | 0 | 3 | Sin secretos en el log (/setup con token), dependencias sin `--legacy-peer-deps` y Dependabot, E2E de humo en cada PR y nocturno. Observabilidad y SBOM aplazados (fuera del piloto). |
| PD-04 | 2 | 0 | 4 | 0 | 8 | Reducido a identificar al paciente; la integración con el HIS queda aplazada. |
| PD-07 | 2 | 3 | 2 | 4 | 0 | Cola sin conexión sellada para el servidor (ADR-0016), idempotencia por id de firma y borrado local al bloquear la tablet; faltan límites de la cola, desfase de reloj y el resto de conflictos. |
| PD-08 | 2 | 0 | 2 | 4 | 0 | Cadena de hash por departamento; sin anclaje externo. |
| PD-10 | 0 a 3 | 3 | 3 | 1 | 0 | Derecho de acceso y EIPD hechos; falta retención por tipo y ENS. |
| **Total** | | **44** | **16** | **19** | **12** | |

Las filas cuentan tareas y subtareas (T-xx.ya) según cómo esté dividido cada bloque, así que los números de bloques
distintos no son comparables entre sí. Las tareas descartadas o retiradas no se cuentan.

Lo más importante según el estado real:

1. **La fase 0 está cerrada** (T-03.5, HSM, descartada: ADR-0003 modificado). Sin clave privada biométrica en el servidor, sellado B-LT con TSA de respaldo, sellado pendiente cuando la TSA cae y autovalidación. Queda contratar las dos TSA cualificadas y el certificado de sello (H-02) y configurarlas en la pantalla «Sello de tiempo» de SuperAdmin (ADR-0017).
2. **PyMuPDF (AGPL-3.0) sustituido** (ADR-0008, 2026-11-29) por reportlab y pypdf, sin dependencias comerciales: el motor queda con licencias permisivas y T-01.3 desbloqueada. De paso, los campos de las páginas giradas caen donde los ve la tablet y la raya «—» de la hoja de evidencias se dibuja bien.
3. **PD-02 (PostgreSQL) está cerrado**: PostgreSQL 16 con RLS (incluidos el cron y los trabajadores, departamento a departamento), copias y recuperación a un instante, jsonb (T-02.1d), el enum de estado en la BD (T-00.6) y el backend preparado para varias réplicas (T-02.6). Ya no bloquea PD-07, PD-08 ni parte de PD-04 y PD-05.
4. **Mucho de las fases 1 a 3 ya existe con otro diseño** (API v1 para el HIS, cola de webhooks, inventario de tablets, derecho de acceso, EIPD): las órdenes se ajustan a lo que hay en lugar de rehacerlo (ver «Desfases» de cada PD).
5. **Sin integración con el HIS por ahora** (decisión sobre el HIS): PD-04 se reduce a identificar al paciente, con la confirmación en la tablet activable desde el panel de IT.
6. **Todas las decisiones abiertas están tomadas** (2026-11-29): ADR-0004, 0005, 0007 y 0008 aceptados, ADR-0010 nuevo, la decisión sobre el HIS («Alcance del piloto») y las decisiones de la sección «Decisiones y riesgos».
7. **La CI de GitHub corre en cada PR** (plan de pago de Actions decidido el 2026-11-29, T-00.4); los checks obligatorios del ruleset «Proteger main» deben estar en verde antes de fusionar.

## Alcance del piloto (decisión del 2026-11-29)

| Bloque | Alcance | Nota |
| --- | --- | --- |
| PD-01, PD-03 | Cerrados | Sin trabajo pendiente (T-03.5, HSM, descartada). |
| PD-02 | **Piloto** | Tareas pendientes de PostgreSQL y multi-tenant. |
| PD-04 | **Fuera del piloto, pendiente** | Sin integración con el HIS (decisión sobre el HIS); sigue como está. |
| PD-05, PD-06, PD-07, PD-08, PD-09, PD-10 | **Piloto** | Todas las tareas pendientes y parciales de cada bloque. |

Dentro de los bloques del piloto todavía no se ha recortado por tarea. Si hay que reducir más, se decide aquí antes de
empezar (candidatas a revisar: T-02.6, T-05.5, T-05.6, T-06.2, T-06.4, T-08.2 y T-09.5).

### Decisión sobre el HIS (2026-11-29)

Decidida por el responsable del producto el 2026-11-29. Estaba en el ADR-0006, retirado el mismo día: queda aquí
como parte del alcance.

1. **De momento no se ofrece integración con el HIS a ningún cliente**, así que no se construye ningún conector.
2. **Cuando un cliente lo necesite:** primero la bandeja de salida (outbox) genérica, que generaliza la cola de webhooks
   actual, y el conector de carpeta; después FHIR o HL7 v2 según el HIS de ese cliente.
3. La entrada para integraciones sigue siendo la API v1 actual (`POST /api/v1/documents` con clave Bearer por
   departamento, OpenAPI y SDK).

## Hoja de ruta por fases

Una fase empieza cuando se cumple el hito de la anterior; PD-10 avanza en paralelo desde la fase 0. No se fijan fechas.

| Fase | Contenido | Hito de salida | Estado |
| --- | --- | --- | --- |
| −1 Preparación | T-00.x | PKI de prueba, CI, contratos, configuración validada y ADR en `main` | Cerrada, con flecos |
| 0 Legal y custodia | PD-01, PD-03 | Firmas con valor legal, biometría custodiada | Cerrada |
| 1 Plataforma segura | PD-02, PD-05, PD-06, PD-09 | Listo para piloto con pacientes reales | En curso: PD-02 casi cerrado; el resto con bases parciales |
| 2 Producto clínico | PD-04 (solo identificación del paciente), PD-07, PD-08 | Auditoría externa de seguridad superada | Por empezar (bases parciales) |
| 3 Escala y cierre | Alta disponibilidad, ENS y EIPD validadas | Producción general | Por empezar |
| Futuro | Integración con el HIS: outbox, conectores, QR/DataMatrix y conciliación (PD-04) | Cuando un cliente lo necesite | Aplazado (decisión sobre el HIS) |

Dependencias que obligan a este orden:

- PD-03 (TSA) antes de PD-08: el anclaje de la auditoría usa la misma TSA.
- PD-02 (PostgreSQL) antes de PD-04, PD-07 y PD-08: las tablas nuevas (outbox, dispositivos, anclas) se crean ya en PostgreSQL y con RLS.
- PD-01 antes de PD-07: la cola offline debe guardar ya el sobre biométrico v2.
- PD-06 antes de PD-05 y PD-07: los agentes y las tablets necesitan confiar en la CA interna.
- Dentro de cada PD, la tarea T-xx.0 de reconocimiento va primero; el resto puede hacerse en paralelo si no toca los mismos archivos.

## Fase −1 Preparación (cerrada)

Creó la infraestructura compartida. Todas sus PR están fusionadas; el detalle de cada tarea está en `docs/historial-tareas/`.

| ID | Tarea | Estado | Resultado y flecos |
| --- | --- | --- | --- |
| T-00.2 | Registro de decisiones | Hecha | `docs/adr/` con plantilla MADR; hoy ADR-0001 a 0012 aceptados, salvo el 0006, retirado (su decisión está en «Alcance del piloto») (índice en `docs/adr/README.md`). |
| T-00.3 | PKI de prueba compartida | Hecha | `tests/pki/`: generador reproducible, TSA y OCSP de prueba dentro del proceso, fixtures de pytest y helper de jest (`backend/src/__tests__/test-pki.ts`). Solo para tests. |
| T-00.4 | CI base | Parcial | Jobs por paquete con caché y filtro por archivos cambiados (`scripts/ci-changes.sh`). Optimizada para consumir pocos minutos de Actions (2026-11-29): `push` solo en `main`, sin CI en PR en borrador, comprobaciones de segundos (scripts, agente, SDK) dentro del job del filtro, imágenes Docker solo si cambian Dockerfile, dependencias o configuración copiada, `node_modules` en caché, `timeout-minutes` en todos los jobs y ejecución completa semanal (lunes). Los E2E van en el workflow reutilizable `e2e.yml` (T-09.3): humo en las PR que tocan backend, tablet o motor, y suite completa a mano y de lunes a viernes por la noche; el servicio postgres:16 vuelve con T-02.2 (jobs backend y e2e). Minutos: plan de pago decidido el 2026-11-29. `main` sí está protegida (ruleset «Proteger main», comprobado el 2026-11-29, en contra de lo anotado ese mismo día): checks obligatorios corregidos a los jobs actuales (se esperaban tres que ya no existían y bloqueaban las fusiones). Las PR lanzan siempre la CI, también las de solo documentación, para que los checks obligatorios informen; el filtro salta el resto de jobs. Jest con 2 procesos y transpilación sin tipos (`backend/tsconfig.jest.json`). |
| T-00.5 | Auditoría de licencias | Hecha | `docs/LICENCIAS.md`, `scripts/check-licenses.sh` y job `licenses`. ADR-0008 aplicado el 2026-11-29: PyMuPDF retirado, sin copyleft fuerte en producción. |
| T-00.6 | Máquina de estados del documento | Hecha | `backend/src/domain/documentState.ts`, único que escribe el estado, con test guardián y matriz completa (ADR-0009). D3 aplicada el 2026-11-29 (IT no reclama; vista previa de solo lectura en la tablet). `Document.status` es un enum de PostgreSQL (`DocumentStatus`, migración 0003 con `down.sql`; un test compara sus valores con `DOCUMENT_STATUS`). Un estado nuevo exige ADR + `ALTER TYPE … ADD VALUE`. |
| T-00.7a | Configuración validada del backend | Hecha | zod en `backend/src/config-schema.ts`; `.env.example` generado con `npm run gen:env-example`. |
| T-00.7b | Configuración validada del motor | Hecha | pydantic-settings en `python-pdf-engine/settings.py`. |
| T-00.8 | Contratos | Hecha | `docs/contracts/`: JSON Schema, `futuro/` con el Anexo B y `openapi.json`, validados en jest. |
| T-00.9 | Línea base de rendimiento | Parcial | `e2e-tests/load/` (4 escenarios k6 y TSA simulada) y `docs/rendimiento-base.md` con datos reales. Falta la prueba sostenida de 1 h. |

## PD-01 Custodia de la clave privada biométrica

**Prioridad: crítica · Fase 0.** La clave privada que descifra las biometrías no debe existir nunca en el servidor de aplicación.

### Problema

El README pide copiar `volumes/keys` como «clave privada biométrica», y a la vez describe un reparto Shamir 2 de 3 con descifrado solo mediante acta. Si la privada vive en el servidor, quien lo comprometa descifra todas las biometrías y el reparto Shamir es decorativo. Además, el cifrado debe ligar la biometría al documento concreto: si no, un vector puede trasplantarse a otro PDF.

### Solución propuesta

Custodia fuera de línea con cifrado híbrido y ligado al documento:

1. **Generación offline.** La herramienta `tools/biometric-escrow` genera el par de claves (RSA-4096 o, mejor, X25519 + HPKE, RFC 9180) en un equipo aislado. La privada se reparte en 3 participaciones Shamir (2 de 3) y se destruye; al servidor solo va la **clave pública**, firmada por el custodio.
2. **Cifrado en la tablet.** Por cada firma: clave AES-256-GCM aleatoria, cifrado del vector, y la clave AES envuelta con la pública (HPKE o RSA-OAEP-SHA256). Como dato asociado (AAD) del GCM va `sha256(PDF original) + id del documento + id de versión de clave`. Así el vector no se puede trasladar a otro documento sin que falle el descifrado.
3. **Rotación por versiones.** Cada clave pública tiene `keyId`. El servidor guarda el historial de públicas y cada sobre cifrado indica con qué `keyId` se hizo. Rotar no exige recifrar lo antiguo.
4. **Incrustación en el PDF.** El sobre cifrado se incrusta en el PDF antes de sellar (archivo adjunto o diccionario propio), de modo que el sello PAdES protege también la biometría.
5. **Descifrado solo offline.** Para un peritaje, dos custodios reconstruyen la privada en el equipo aislado, descifran y se genera un acta firmada. El servidor no tiene ruta de código de descifrado.

Alternativa descartada: un HSM en el servidor. Protege la clave de robo, pero el servidor podría seguir pidiendo descifrados; para este caso de uso la custodia offline es más fuerte y más barata.

### Desfases con el código (2026-11-29)

- T-01.2: la orden pide un formato de sobre nuevo (`wrappedKey`, AAD `documentId|pdfSha256|keyId`). El ADR-0001 manda mantener el sobre v2 actual (`encryptedKey`, vínculo `CLINICSIGN-BIO-v2`) y añadir `alg`. El Anexo B y `docs/contracts/futuro/` deben alinearse con el ADR.
- T-01.1: un Docker secret global `biometric_public_keys` chocaría con las claves públicas por departamento que ya están en la BD, con panel de IT y auditoría. El `keyId` real es un hash SPKI, no `bio-AAAA-MM`. El criterio «grep de private sin resultados» es incompatible con detectar la privada al arrancar. **Decidido:** las claves públicas siguen en la BD por departamento; T-01.1 solo elimina la generación, carga y uso de la privada en el servidor.
- T-01.4: `generate` ya existe y el acta se genera siempre (`decrypt --case/--witness`), no con `--acta`. «Borrar la privada de memoria» no se puede garantizar en Python. Shamir está implementado a mano: **decidido** sustituirlo por una librería auditada.
- T-01.3: el adjunto ya se escribe con pypdf (`python-pdf-engine/pdf_canvas.py`, ADR-0008 aplicado); `AFRelationship`/`/AF` se añaden ahí.

### Tareas

1. **T-01.0 Reconocimiento.** Orden: «Localiza todo el código que lee, escribe o usa `volumes/keys`, la clave biométrica o cualquier función de descifrado en backend/, python-pdf-engine/ y tools/biometric-escrow/. Entrega un informe en docs/archivo/pd-01-recon.md: qué clave hay en el servidor (pública, privada o ambas), qué algoritmo usa el frontend para cifrar, qué se incrusta en el PDF y si existe AAD ligado al documento. No cambies código.»
   - **Estado (2026-11-29): Hecha.** Informe en `docs/archivo/pd-01-recon.md`.
   - Aceptación: informe con rutas y líneas exactas.
2. **T-01.1 Eliminar la privada del servidor.** Orden: «Haz que el backend cargue solo una clave pública (PEM o JWK) desde un Docker secret `biometric_public_keys` (lista JSON de `{keyId, publicKey, activeFrom, custodianSignature}`). Elimina cualquier carga, generación o uso de clave privada biométrica en backend/ y python-pdf-engine/. Si al arrancar se detecta una privada en `volumes/keys`, el backend no arranca y registra un error que remite a docs/IT\_DEPLOYMENT\_GUIDE.md.»
   - **Estado (2026-11-29): Hecha.** El servidor ya no genera, carga ni usa la clave privada (no hay ruta de descifrado) y no arranca si encuentra `biometric_private.pem`; `BIOMETRIC_SERVER_KEY` retirada; las claves públicas siguen en la BD por departamento (decisión del 2026-11-29); importación de claves RSA de 4096 bits como mínimo y la herramienta del custodio genera 4096.
   - Aceptación: `grep` de «private» en rutas de clave biométrica del servidor sin resultados; test que verifica que el arranque falla con privada presente.
3. **T-01.2 Sobre cifrado v2 con AAD.** Orden: «En frontend-tablet/, implementa `encryptBiometric(vector, {documentId, pdfSha256, keyId})` con WebCrypto: AES-256-GCM con clave aleatoria, envoltura RSA-OAEP-SHA256 (o HPKE si hay librería auditada), AAD = documentId|pdfSha256|keyId. Formato del sobre: JSON versionado `{v:2, keyId, alg, wrappedKey, iv, aad, ciphertext}` en base64url. Mantén la lectura del formato v1 para firmas antiguas. El backend rechaza sobres cuyo pdfSha256 no coincida con el documento.»
   - **Estado (2026-11-29): Hecha (fase 0).** Sobre v2 con `alg` (RSA-OAEP-256+A256GCM, fuera de la AAD); la tablet no cifra con claves de menos de 3072 bits (las nuevas son de 4096); el backend exige `keyId` en v2 y rechaza otro `alg`; test del custodio con AAD alterada. La emisión de v1 para documentos sin nonce se mantiene.
   - Aceptación: tests Vitest de cifrado; test jest de rechazo por hash distinto; test de la herramienta de custodia que descifra un sobre v2 y falla con AAD alterado.
4. **T-01.3 Incrustar el sobre bajo el sello.** Orden: «En python-pdf-engine/, incrusta el sobre v2 como archivo adjunto `biometric-envelope.json` (AFRelationship=Data) antes de aplicar el sello PAdES. Añade un endpoint de verificación que confirme que el adjunto está cubierto por el rango de bytes firmado.»
   - **Estado (2026-11-29): Hecha (fase 0).** Adjuntos con `/AFRelationship /Data` en `/AF`; `POST /api/pdf/verify-attachments` comprueba que quedan bajo el sello; test que altera el adjunto. Se conserva el nombre `biometric_data`.
   - Aceptación: test pytest que altera el adjunto y comprueba que la firma deja de validar.
5. **T-01.4 Ceremonia de claves.** Orden: «En tools/biometric-escrow/, añade los comandos `generate` (genera par, reparte 2 de 3, exporta la pública firmada por el custodio y borra la privada de memoria), `rotate` y `decrypt --acta`. Documenta la ceremonia paso a paso en docs/CEREMONIA\_CLAVES.md: equipo aislado, testigos, dónde se guarda cada participación (sobre lacrado, caja fuerte distinta) y plantilla de acta.»
   - **Estado (2026-11-29): Hecha (fase 0).** `rotate` (registro firmado: prueba de posesión y aval de la clave anterior), `verify-rotation`, `migrate-server-key`, RSA 4096 y `docs/CEREMONIA_CLAVES.md`. Pendiente aparte: sustituir el Shamir propio por una librería auditada (decisión del 2026-11-29).
   - Aceptación: test que reconstruye con 2 de 3 y falla con 1; documento revisado por un humano.
6. **T-01.5 Copias y documentación.** Orden: «Actualiza README, IT\_DEPLOYMENT\_GUIDE y scripts de copia: `volumes/keys` deja de existir; se respalda solo el historial de claves públicas.»
   - **Estado (2026-11-29): Hecha (fase 0).** Copias (`backup.sh` no copia una privada y avisa), README, guía de IT, `setup-install.sh` y `docker-compose.yml` sin clave privada biométrica.

### Pruebas en CI

- Cifrado y descifrado de extremo a extremo con un par de claves de prueba generado en el propio test.
- Test negativo: sobre de un documento A presentado con el documento B debe fallar.

## PD-02 Migración a PostgreSQL y aislamiento multi-tenant

**Prioridad: alta · Fase 1.** PostgreSQL 16 con Row-Level Security convierte el aislamiento entre departamentos en una garantía de la base de datos, no solo del código.

### Problema

- No hay alta disponibilidad ni posibilidad de varias instancias del backend.
- El aislamiento entre tenants depende de que cada consulta Prisma recuerde filtrar por `tenantId`. Un olvido es una fuga de datos clínicos entre departamentos.

### Solución propuesta

1. **PostgreSQL 16** en un contenedor propio, red interna, sin puertos publicados, volumen dedicado y usuario de aplicación sin privilegios de superusuario ni de `BYPASSRLS`.
2. **Row-Level Security** en todas las tablas con `tenant_id`: política `tenant_id = current_setting('app.tenant_id')::uuid`. El backend abre una transacción por petición y ejecuta `SET LOCAL app.tenant_id`. Si el código olvida un filtro, la BD devuelve cero filas en lugar de datos de otro departamento.
3. **Rol separado para SuperAdmin** con política propia, y otro rol solo para migraciones.
4. **Copias consistentes**: `pg_dump` diario cifrado y archivado WAL continuo (pgBackRest o WAL-G) para recuperar a un punto en el tiempo. Prueba de restauración automática semanal.
5. **Preparado para escalar**: backend sin estado (sesiones en JWT, nada en memoria), adaptador Redis de Socket.io para varias instancias, y PgBouncer si se superan unas decenas de conexiones.
6. **Ficheros PDF fuera de la BD**, en `volumes/uploads` con nombre = hash, o en un almacenamiento S3 on-premise (MinIO) si el volumen crece. La BD guarda solo metadatos y hash.

### Desfases con el código (2026-11-29)

- T-02.3: la extensión de Prisma ya existe; hay que endurecerla (sin contexto no debe consultar, no respetar `tenantId` explícito ajeno, cubrir `/api/v1`, Socket.io y cron), no crearla.
- T-02.1 no menciona el modo standalone (ejecutable sin Docker) ni el `Dockerfile`: **decidido:** el standalone se retira al pasar a PostgreSQL.

### Tareas

1. **T-02.0 Reconocimiento.** Orden: «Inventaria backend/prisma/schema.prisma: modelos, cuáles tienen tenantId, índices, tipos específicos de la BD anterior y consultas `$queryRaw`. Lista en docs/archivo/pd-02-recon.md cada consulta Prisma que no filtra por tenantId y por qué.»
   - **Estado (2026-11-29): Hecha.** Inventario en docs/archivo/pd-02-recon.md.
2. **T-02.1 Proveedor PostgreSQL.** Orden: «Cambia el datasource de Prisma a postgresql. Añade el servicio `db` (postgres:16-alpine) a docker-compose.yml con healthcheck, volumen `volumes/pg`, contraseña como Docker secret y sin `ports`. Regenera las migraciones como línea base nueva (`0001_init_postgres`). Convierte ids a uuid, fechas a timestamptz y campos JSON a jsonb.»
   - **Estado (2026-11-29): Hecha.** Datasource `postgresql`, ids y claves ajenas `uuid` (salvo `Device.id`, que fija la tablet), fechas `timestamptz(3)` y línea base `0001_init_postgres` (sustituye a las 22 migraciones anteriores). Servicio `db` (postgres:16-alpine) como UID 70, solo lectura, sin capacidades, sin puertos y solo en la red interna `clinicsign-db`; datos en `PG_VOLUME_PATH` (`./volumes/pg`). La contraseña es el Docker secret `db_password` y `backend/docker-entrypoint.sh` compone `DATABASE_URL` (ver Anexo C). Un id que no es un UUID responde 404 (P2023). **jsonb (T-02.1d, 2026-11-29):** `Document.{extractedMetadata, evidenceJson, sealJson, previousPdfSha256s, previousPdfPaths}`, `WebhookDelivery.payload` y `Template`/`GlobalTemplate.schemaJson` son `jsonb` (migración 0004 reversible con `down.sql`; la marca `[GDPR_PURGED]` de la purga pasa a cadena JSON). La API sigue mostrando texto (`json replacer` de Express en `lib/json-column.ts`): contratos sin cambios. `Device.capabilities` sigue como texto: es texto libre, no JSON. `PendingSeal.payload` sigue como texto cifrado. La búsqueda del derecho de acceso (NHC/DNI) usa la ruta con `equals` y las variantes mayúscula/minúscula, porque los filtros JSON de Prisma no admiten `mode: insensitive`. El cuerpo del webhook se serializa al entregar (jsonb no conserva el texto) y es el mismo que se firma y se envía. El modo standalone (ejecutable sin Docker) se retiró del todo el 2026-11-29: sin `pkg` en el backend, sin `start_poc_*`, sin `STANDALONE_MODE` ni ramas `isStandalone`; el job E2E sirve la tablet con `vite preview` (ver docs/historial-tareas/T-02.1-standalone.md).
   - Aceptación: `npx prisma migrate deploy` limpio en una BD vacía; todos los tests jest pasan contra PostgreSQL.
3. **T-02.2 Tests contra PostgreSQL.** Orden: «Sustituye la BD temporal por archivo de jest por Testcontainers (o un servicio postgres en CI) con un esquema por archivo de test. Actualiza .github/workflows/ci.yml.»
   - **Estado (2026-11-29): Hecha.** Sin Testcontainers (sin dependencia nueva): `TEST_DATABASE_URL` apunta a un PostgreSQL (en local `npm run db:test:up`; en la CI, servicio postgres del job). `global-setup.ts` crea una BD plantilla migrada y cada archivo de test trabaja en su propia BD copiada con `CREATE DATABASE … TEMPLATE` (≈0,25 s); `global-teardown.ts` las borra. BD por archivo en lugar de esquema por archivo: el aislamiento es el mismo y no hay que migrar cada esquema.
4. **T-02.3 Row-Level Security.** Orden: «Crea una migración SQL que active RLS y FORCE RLS en cada tabla con tenant\_id, con política basada en `current_setting('app.tenant_id', true)`. Crea los roles `app_user` (sin BYPASSRLS), `app_superadmin` y `app_migrator`. En el backend, añade un middleware que, tras autenticar, envuelva la petición en `prisma.$transaction` y ejecute `SET LOCAL app.tenant_id`. Usa una extensión de Prisma Client para que sea imposible consultar fuera de ese contexto.»
   - **Estado (2026-11-29): Hecha (ADR-0011, opción B).** Migración `0002_row_level_security`: `ENABLE` y `FORCE ROW LEVEL SECURITY` en las 13 tablas con `tenantId`, `Tenant` (su fila), `TemplateRule` (por su plantilla), `SuperAdmin` y `GlobalTemplate` (solo `app_superadmin`). Roles `app_user` y `app_superadmin` (sin `BYPASSRLS`) y `clinicsign_app` (`NOINHERIT`, sin privilegios propios: sin `SET ROLE` no lee nada); `app_migrator` es el superusuario del contenedor y solo lo usa el servicio `db-migrate`. **Desfase con la orden:** no hay una transacción por petición; cada consulta fija rol y `app.tenant_id` con `set_config` en una transacción corta en lote (`backend/src/lib/prisma.ts`) y las transacciones interactivas lo fijan al empezar. El contexto lo ponen `resolve-tenant` (HTTP), `runAsTenant` (API v1, servicios que reciben `tenantId`, auditoría) y `runAsSystem` (SuperAdmin, IT global, login por slug, verificación pública, cron, trabajadores y arranque). Sin contexto, la consulta se rechaza. La extensión `tenant-filter.ts` se mantiene como primera capa. Test de fuga `t02-3c-tenant-leak.test.ts` generado desde el router (sesión de IT y API v1), comprobado con mutaciones: detecta una ruta sin filtro y, con RLS, la BD sola la frena. **Cron y trabajadores (2026-11-29):** ya procesan departamento a departamento: solo la lista de departamentos se lee como `app_superadmin` y el trabajo de cada uno corre con `runAsTenant` (rol `app_user`, RLS) y su `tenantId` en el `where` (`backend/src/lib/tenant-jobs.ts`: caducidad, bloqueos, purga RGPD, renovación de sellos de archivo, caducidad de certificados, sellado pendiente y cola de webhooks). Un departamento que falla no detiene a los demás; los topes de la pasada (`limit` y el corte por fallos seguidos del motor) valen para todos los departamentos juntos, no por departamento. Test `t02-3-jobs-per-tenant.test.ts`. Quedan como `runAsSystem` solo lo que cruza departamentos por diseño (SuperAdmin, login por slug, verificación pública por CSV, arranque).
   - Aceptación: test que crea dos tenants, autentica como A y demuestra que ninguna ruta de la API devuelve datos de B, incluso llamando al repositorio sin filtro.
5. **T-02.4 Migración de datos.** Copiar a PostgreSQL los datos de una instalación anterior.
   - **Estado (2026-11-29): Retirada.** No había ninguna instalación con datos que migrar: la herramienta, su test y su documentación se quitaron (quedan en el historial de git).
6. **T-02.5 Copias y restauración.** Orden: «Haz en scripts/ las copias con pg\_dump cifrado con age o gpg y archivado WAL con pgBackRest. Añade scripts/restore-test.sh que restaura en un contenedor temporal y ejecuta comprobaciones de integridad (recuentos, cadena de auditoría, un PDF al azar valida).»
   - **Estado (2026-11-29): Hecha.** `backup.sh` vuelca con `pg_dump` (formato custom), los roles (`pg_dumpall --roles-only`, sin contraseñas) y el recuento por tabla, cifrado con el mismo esquema AES-256/PBKDF2 de antes en lugar de age o gpg (mismas contraseñas y procedimientos de IT; sin herramientas nuevas en el servidor). `scripts/restore-test.sh` restaura en un postgres:16-alpine temporal sin red y comprueba recuentos, cadena de auditoría (con el código del backend) y un PDF firmado al azar; `restore.sh --drill` lo usa y `--yes` aparta la BD actual renombrándola. Job semanal `restore-test` en la CI (lunes y a mano) y cron semanal en la guía de IT. **T-02.5b (2026-11-29): Hecha.** Herramienta: pgBackRest (ADR-0012, aceptada el 2026-11-29 frente a WAL-G). Imagen `db/` (postgres:16-alpine con el paquete `pgbackrest` de Alpine) con `archive_mode=on` y `archive_timeout=60` (pérdida máxima ~1 min); repositorio cifrado AES-256 en su propio volumen (`PGBACKREST_REPO_PATH`, UID 70) con la contraseña en el secreto `pgbackrest_cipher_pass`; retención `PGBACKREST_RETENTION_FULL` copias completas. El contenedor conserva solo lectura, UID 70, sin capacidades y la red interna; el healthcheck crea la stanza y no da el contenedor por sano sin ella, y `verify-containers.sh` comprueba el archivado. `backup.sh` hace además la copia física (completa el domingo, diferencial el resto) y `restore-test.sh --pitr` restaura hasta un punto con nombre en un contenedor temporal sin red y comprueba que se detiene exactamente en él; va en el job semanal `restore-test` de la CI. Procedimiento de recuperación real a un instante en la guía de IT §3. Fusionada (PR #38).
7. **T-02.6 Escalado horizontal.** Orden: «Añade el adaptador @socket.io/redis-adapter detrás de una variable `REDIS_URL` opcional y un servicio redis en compose (perfil `ha`). Verifica que no queda estado en memoria del proceso (colas, sesiones, bloqueos) y documenta los que haya.»
   - **Estado (2026-11-29): Hecha (el backend queda listo; desplegar varias réplicas es otra tarea).** `REDIS_URL` opcional (`config-schema.ts`, `.env.example`, Anexo C) y servicio `redis` (7.2, última con licencia BSD; sin persistencia; red interna) en el perfil `ha` de compose. Con `REDIS_URL`: adaptador de Socket.io, límites de peticiones compartidos (`rate-limit-redis`; si Redis cae no bloquean) y un cerrojo por trabajo para el cron y la cola de webhooks (`runExclusive`; si Redis falla el trabajo se salta ese turno). La cadena de auditoría la serializa PostgreSQL (`pg_advisory_xact_lock` en `withAuditTransaction`), con o sin Redis. La caché de 30 s de tablets queda por proceso: un bloqueo tarda ≤ 30 s en verse en cada réplica, igual que hoy en una. Inventario del resto del estado en memoria y requisitos para desplegar réplicas (sin `container_name`, afinidad de sesión de Socket.io y `uploads` compartido): docs/IT_DEPLOYMENT_GUIDE.md §5. Dependencias nuevas, todas MIT y de los equipos de Socket.io, express-rate-limit y Redis: `@socket.io/redis-adapter`, `redis` (cliente oficial) y `rate-limit-redis`; alternativa descartada: `ioredis` (igual de válida, pero el adaptador y el limitador ya documentan `redis`).

### Subdivisión

T-02.1 y T-02.3 son demasiado grandes para una sesión y cruzan ámbitos. Se ejecutan así (las órdenes de arriba siguen siendo la referencia):

- **T-02.1a**: servicio `db` en compose, secreto de contraseña, healthcheck, volumen, sin puertos.
- **T-02.1b** · Esquema: datasource PostgreSQL, tipos (uuid, timestamptz, jsonb) y migración base `0001_init_postgres`.
- **T-02.1d**: campos JSON guardados como texto a `jsonb` (migración 0004), sin cambiar la forma de la API.
- **T-02.1c**: adaptar `$queryRaw`, ordenaciones y comparaciones que dependían de la BD anterior; todos los tests en verde contra PostgreSQL.
- **T-02.3a** · Esquema: migración con RLS, FORCE RLS, políticas y roles `app_user`, `app_superadmin`, `app_migrator`.
- **T-02.3b**: middleware de contexto de tenant con `SET LOCAL` y extensión de Prisma Client que impide consultar fuera de él.
- **T-02.3c**: test de fuga entre tenants generado recorriendo todas las rutas del router.

### Pruebas en CI

- Suite completa de jest contra PostgreSQL.
- Test de fuga entre tenants por cada ruta de la API (generado recorriendo el router).
- Restauración semanal en un job programado.

## PD-03 Valor legal a largo plazo: TSA obligatoria y PAdES-B-LTA

**Prioridad: crítica · Fase 0.** Todo documento firmado debe salir como PAdES-B-LT con sello de tiempo cualificado, y ampliarse periódicamente a B-LTA para que siga siendo verificable durante todo el plazo de conservación de la historia clínica.

### Problema

- Con la TSA opcional, la hora de la firma es la del reloj del servidor: una prueba débil ante un perito.
- Un PAdES sin información de revocación incrustada deja de poder validarse cuando caduca el certificado o desaparece la CRL u OCSP de la CA.
- La Ley 41/2002 obliga a conservar la documentación clínica al menos 5 años desde el alta, y muchas comunidades exigen más. Los certificados duran 2 o 3 años.

### Solución propuesta

1. **Nivel mínimo B-LT en el momento del sellado**: firma PAdES con sello de tiempo de una TSA cualificada (lista de confianza eIDAS), y DSS con la cadena completa, respuestas OCSP o CRL del certificado del departamento y de la TSA.
2. **TSA obligatoria en producción**: sin TSA disponible no se entrega el documento como definitivo. Queda en estado `PENDIENTE_SELLO_TIEMPO` y un reintento con retroceso exponencial lo completa. Se configuran dos TSA (principal y respaldo).
3. **Ampliación a B-LTA**: un trabajo programado añade un sello de tiempo de documento (DocTimeStamp) y refresca la información de validación antes de que caduque el certificado de la TSA del último sello (por ejemplo, 6 meses antes).
4. **Validación propia en cada paso**: tras sellar, el motor valida el PDF resultante con pyHanko y guarda el informe. Un PDF que no valida no sale del sistema.
5. **Reloj del servidor**: NTP contra los servidores del hospital, con alarma si la deriva supera 1 segundo.
6. **Certificado del departamento**: certificado de sello electrónico cualificado (persona jurídica), idealmente en un HSM o token PKCS#11. Si es un .p12, se guarda cifrado y solo lo descifra el motor.

### Desfases con el código (2026-11-29)

- T-03.1: `PADES_LEVEL` y el `ValidationContext` ya existen, pero sin B-LT; hoy `PADES_LEVEL=B-LT` impide arrancar el motor. El nivel por defecto real es B-B, no B-T.
- T-03.3: el endpoint y el trabajo ya existen como `renew-archive-timestamp` y la renovación de las 4:30; falta versionar y cubrir los B-LT.
- T-03.2 y T-03.4 crean estados nuevos (`PENDIENTE_SELLO_TIEMPO`, `ERROR_SELLADO`): los define el ADR-0010 (aceptado). El test con toxiproxy solo existe hoy contra la TSA real de DigiCert; debe usar la TSA de `tests/pki`.

### Tareas

1. **T-03.0 Reconocimiento.** Orden: «Describe en docs/archivo/pd-03-recon.md qué nivel PAdES produce hoy python-pdf-engine (B-B, B-T, B-LT), cómo se configura la TSA, qué pasa si la TSA falla y si se incrusta DSS. Adjunta la salida de `pyhanko sign validate --pretty-print` de un PDF de ejemplo.»
   - **Estado (2026-11-29): Hecha.** Informe en `docs/archivo/pd-03-recon.md`.
2. **T-03.1 Sellado B-LT.** Orden: «Configura pyHanko para firmar con `embed_validation_info=True`, `use_pades_lta=False` en la firma inicial, un `ValidationContext` con las raíces de confianza configuradas y `fetchers` de OCSP y CRL. Añade la variable `PADES_LEVEL` (B-T | B-LT | B-LTA, por defecto B-LT en producción). Si la red no permite OCSP, admite CRL precargadas desde `volumes/engine-cert/crl/`.»
   - **Estado (2026-11-29): Hecha (fase 0).** `PADES_LEVEL=B-LT` por defecto (sello de la TSA + DSS); B-LT/B-LTA ya no bajan a B-T en silencio; revocación obligatoria con red. Pendiente: CRL precargadas para instalaciones sin OCSP.
   - Aceptación: un PDF de prueba valida como B-LT con pyHanko usando una CA y TSA de test generadas en la suite.
3. **T-03.2 TSA obligatoria con cola.** Orden: «Añade `TSA_REQUIRED=true` (por defecto en producción) y `TSA_URLS` (lista ordenada). Si ninguna responde, el backend marca el documento como `PENDIENTE_SELLO_TIEMPO`, no lo entrega como definitivo y lo reintenta con retroceso exponencial (1 min a 1 h). Alerta a IT tras 30 minutos sin TSA. La interfaz de la tablet muestra «firmado, pendiente de sello de tiempo».»
   - **Estado (2026-11-29): Hecha (fase 0).** `TSA_URLS` con TSA de respaldo; sin TSA por defecto; ninguna TSA → 503 `/errors/tsa-unavailable`; el backend deja el documento en `PENDING_TIMESTAMP` (ADR-0010) con la orden de sellado cifrada, reintenta de 1 min a 1 h y avisa a los 30 min; la tablet muestra «pendiente de sello». `TSA_POLICY=strict` por defecto en docker-compose.
   - Aceptación: test de integración con toxiproxy que corta la TSA, comprueba el estado pendiente y la recuperación al volver.
4. **T-03.3 Ampliación LTA programada.** Orden: «Crea en el backend un trabajo diario que seleccione los documentos cuyo último sello de tiempo caduque en menos de 180 días, llame a un endpoint nuevo del motor `/pdf/extend-lta` (añade DSS actualizado y DocTimeStamp) y guarde la nueva versión conservando las anteriores. Registra cada ampliación en la auditoría.»
   - **Estado (2026-11-29): Hecha (fase 0).** El motor añade el primer sello de archivo a los B-LT; el backend amplía B-LT y B-LTA y conserva cada versión anterior (`<nombre>.vN.pdf`), que la purga RGPD también borra.
   - Aceptación: test con un certificado de TSA de prueba a punto de caducar.
5. **T-03.4 Autovalidación.** Orden: «Tras cada sellado o ampliación, valida el PDF con pyHanko y guarda el informe JSON junto al documento. Si la validación falla, el documento queda en `ERROR_SELLADO`, no se entrega y se alerta.»
   - **Estado (2026-11-29): Hecha (fase 0).** Autovalidación con pyHanko tras sellar (integridad, confianza con `PADES_TRUST_ROOTS_FILE`, sello de tiempo, DSS); si falla, `SEAL_ERROR` (ADR-0010), no se entrega y IT reintenta (`POST /api/documents/:id/retry-seal`); el informe se guarda en `sealJson`.
6. **T-03.5 Firma con HSM o PKCS#11.** Orden: «Añade soporte opcional `SIGNER_BACKEND=pkcs11` con `PKCS11_MODULE`, `PKCS11_SLOT` y el PIN como Docker secret, usando `pyhanko.sign.pkcs11`. Mantén .p12 como alternativa, cifrado en reposo.»
   - **Estado (2026-11-29): Descartada.** Para este proyecto basta con el `.p12` cifrado (ADR-0003, modificación del 2026-11-29). La contraseña del `.p12` ya va como Docker secret y cifrada en BD. El riesgo residual (clave extraíble) se documenta en la guía de configuración segura (T-10.4).
7. **T-03.6 Control de reloj.** Orden: «Añade a verify-containers.sh y al endpoint de salud una comprobación de deriva NTP; documenta en la guía de IT que el host debe sincronizar con los NTP del hospital.»
   - **Estado (2026-11-29): Hecha.** `backend/src/services/clock.service.ts` (SNTP), reloj en `/api/health`, bloque `[reloj]` en `scripts/verify-containers.sh` y guía de IT. La deriva degrada la salud (aviso, no alarma activa); el motor comparte el reloj del host.

8. **T-03.7 TSA configurable desde la pantalla (ADR-0017).** Orden: «Que SuperAdmin configure desde una pantalla las TSA de la instalación (URL, autenticación básica, certificado de cliente o token, y raíces confirmadas con "Probar conexión"); el backend la guarda cifrada y la pasa al motor en cada sellado; las variables de entorno quedan como alternativa. Sin TSA configurada se sella sin sello de tiempo, con aviso visible y sello posterior al configurarla.» Partes: a (motor), b (backend y datos), c (pantalla), d (sin TSA y sello posterior).
   - **Estado (2026-11-30): Hecha (ADR-0017 aceptado).** a) Motor: `tsa_config` en `flatten`, `sign` y `renew-archive-timestamp` (básica en UTF-8, cabecera o certificado de cliente cargado en `memfd` con la clave cifrada), raíces por petición, `/api/tsa/test` y `tsa_env` en `/health`; la TSA de `tests/pki` exige cada autenticación. b) Backend: `InstallationSetting` (migración 0008, solo `app_superadmin`), secretos cifrados por TSA y campo, caché de 30 s, rutas `/api/superadmin/tsa*` y eventos `TSA_CONFIG_CHANGED`, `TSA_CONNECTION_TESTED` (sin URL ni secretos) y `LATE_TIMESTAMP_ADDED`. c) Pantalla «Sello de tiempo» de SuperAdmin y aviso a IT (`sealing.tsa` en `/api/health/details`). d) `Document.lateTimestampPending`: sello posterior al guardar la TSA y cada hora, reutilizando la ampliación LTA (versión anterior conservada); `/verificar` lo explica. La renovación y el sello posterior no se solapan (cola en el proceso y el mismo cerrojo de Redis).

### Pruebas en CI

- PKI de prueba completa (CA raíz, intermedia, certificado de sello, TSA y OCSP de test) generada en la suite.
- Validación B-LT y B-LTA de los PDF producidos.
- Test de TSA caída incluido en un job de integración nocturno.

## PD-04 Integración con HIS e identificación del paciente

> **Alcance decidido (2026-11-29).** De momento no se ofrece integración con el HIS a ningún cliente (decisión sobre el HIS). PD-04 se reduce a la identificación del paciente. La confirmación del paciente en la tablet debe poder activarse o desactivarse desde el panel de IT, nunca fijada en el código. La outbox, los conectores (carpeta, FHIR, HL7), la lectura QR/DataMatrix y la conciliación quedan aplazados hasta que un cliente con HIS lo necesite.

**Prioridad: alta · Fase 2.** Cada documento debe llegar con paciente y episodio identificados de forma inequívoca, confirmarse en la tablet antes de firmar y volver firmado al repositorio documental del HIS por un conector estándar.

### Problema

El README no explica cómo se asocia el PDF al paciente ni adónde vuelve el firmado. Sin eso hay tres riesgos: que se firme el documento de otro paciente, que el firmado quede fuera de la historia clínica y que no haya trazabilidad entre el documento del HIS y el sellado.

### Solución propuesta

1. **Metadatos de identificación en la entrada**, por orden de preferencia:
   - Petición directa del HIS por API (FHIR `DocumentReference` o REST) con NHC, episodio, tipo documental y departamento.
   - Nombre de archivo con plantilla configurable (`{NHC}_{EPISODIO}_{TIPO}.pdf`).
   - Lectura de un código QR o DataMatrix que el HIS imprime en el documento.
   - Extracción de texto por zonas definidas en la plantilla (último recurso, con confirmación manual).
2. **Confirmación en la tablet**: antes de firmar se muestran nombre, iniciales y fecha de nacimiento parcial del paciente, y el profesional confirma. Para consentimientos se puede exigir que el paciente confirme su fecha de nacimiento.
3. **Retorno por conectores intercambiables** (patrón adaptador):
   - Carpeta de salida por departamento (el más simple, ya compatible con muchos HIS).
   - FHIR R4: `DocumentReference` + `Binary` contra el servidor FHIR del hospital.
   - HL7 v2 `MDM^T02` por MLLP para HIS antiguos.
   - Webhook firmado con HMAC para integraciones a medida.
4. **Bandeja de salida fiable (outbox)**: el envío al HIS se registra en una tabla `outbox` en la misma transacción que el sellado y un trabajador lo entrega con reintentos e idempotencia (clave = id del documento + versión). Nada se pierde si el HIS está caído.
5. **Datos mínimos**: el sistema guarda solo NHC, episodio y nombre para mostrar; nada de diagnósticos.

### Desfases con el código (2026-11-29)

- T-04.3: la API ya existe como `/api/v1/documents` con clave Bearer por departamento y su OpenAPI en `docs/contracts/openapi.json`; **decidido:** se mantiene la API actual y se amplía con episodio y tipo documental.
- Identificación: hoy el texto del PDF es el método principal (con la API), no el último recurso; la estrategia de nombre de archivo no existe.
- T-04.5: la outbox debe generalizar la cola de webhooks existente; el webhook firmado con HMAC del punto 3 ya está hecho.
- T-04.1: `identificationMethod` choca con el campo homónimo de `SignatureSlot`; usar otro nombre.

### Tareas

1. **T-04.0 Descubrimiento con el cliente (humano).** Antes de programar, IT del hospital debe indicar qué HIS usa, qué interfaces expone (FHIR, HL7 v2, carpeta, API propia) y el identificador de paciente de referencia. Plantilla de preguntas en docs/pd-04-preguntas-his.md.
   - **Estado (2026-11-29): Aplazada** (decisión sobre el HIS: sin cliente con HIS).
2. **T-04.1 Modelo de datos.** Orden: «Añade a Document los campos `patientMrn`, `encounterId`, `patientDisplayName`, `documentType`, `sourceSystem`, `externalId` y `identificationMethod` (API | FILENAME | QR | TEXT | MANUAL). Migración Prisma nueva. Los documentos sin paciente identificado quedan en estado `PENDIENTE_IDENTIFICACION` y no aparecen en la bandeja de firma.»
   - **Estado (2026-11-29): Parcial.** `Document.externalId` ya existe (único por departamento); NHC, DNI y nombre solo viven en el JSON `extractedMetadata`. Ojo: `identificationMethod` ya existe en `SignatureSlot` con otro significado.
3. **T-04.2 Extractores de identificación.** Orden: «Implementa en el backend una interfaz `PatientIdentifier` con las estrategias nombre de archivo (plantilla configurable por tenant y regex validada), QR/DataMatrix (endpoint nuevo del motor con zxing-cpp o pyzbar sobre la primera página) y API. La configuración por tenant elige el orden. Cada estrategia devuelve el resultado y su confianza.»
   - **Estado (2026-11-29): Parcial.** Hoy la identificación sale del texto del PDF por regex (`document-intelligence.service.ts`) o del campo `patient` de la API v1. Falta la interfaz común, la estrategia de nombre de archivo (`Template.filenamePattern` es el nombre de salida, no de entrada), el orden configurable y la confianza. El QR/DataMatrix (T-04.2b) queda aplazado.
   - Aceptación: tests por estrategia con PDF de ejemplo; test de que un nombre de archivo no válido acaba en `PENDIENTE_IDENTIFICACION`.
4. **T-04.3 API de entrada para el HIS.** Orden: «Crea `POST /api/v1/integrations/documents` (multipart: PDF + metadatos JSON) autenticada con credencial de integración por tenant (OAuth2 client credentials o mTLS). Valida con zod y exige idempotencia por `externalId`. Publica el contrato en OpenAPI 3.1 en docs/api/.»
   - **Estado (2026-11-29): Parcial.** Casi hecha con otro diseño: `POST /api/v1/documents` (multipart, zod, 409 por `externalId` duplicado, clave Bearer por departamento con permisos), OpenAPI 3.1 en `docs/contracts/openapi.json` y SDK TypeScript y .NET. Decidido mantenerla: falta añadir los metadatos de episodio y tipo documental.
5. **T-04.4 Confirmación en la tablet.** Orden: «En frontend-tablet/, añade antes del lienzo de firma una pantalla de confirmación con nombre, NHC parcial y tipo de documento. El profesional confirma; opcionalmente (configurable por plantilla) el paciente introduce su fecha de nacimiento y se compara con la del HIS. La confirmación se registra en la auditoría.»
   - **Estado (2026-11-29): Parcial.** `SignerIdentityDialog` ya propone nombre y DNI del PDF y el profesional confirma. Falta la pantalla previa con NHC parcial y tipo, la fecha de nacimiento y el evento de auditoría propio. **Decidido:** la confirmación del paciente (y la de la fecha de nacimiento) se activa o desactiva desde el panel de IT; nunca fija en el código.
6. **T-04.5 Outbox y conectores de salida.** Orden: «Crea la tabla `outbox` y un trabajador con reintentos exponenciales, cola de mensajes muertos y panel en IT. Implementa los adaptadores `FolderConnector`, `FhirConnector` (DocumentReference + Binary, autenticación configurable) y `Hl7MdmConnector` (MLLP, ACK obligatorio). Cada tenant configura uno o varios.»
   - **Estado (2026-11-29): Aplazada** (decisión sobre el HIS). Base existente: una cola persistente de webhooks firmados con HMAC (`WebhookDelivery`, 7 reintentos con retroceso, estado FAILED) y su lista en el panel. Falta generalizarla a outbox en la misma transacción del sellado, entregar el PDF y los conectores de carpeta, FHIR y HL7.
   - Aceptación: tests con un servidor FHIR de prueba (HAPI FHIR en contenedor) y un receptor MLLP simulado; test de reintento tras caída.
7. **T-04.6 Conciliación.** Orden: «Añade un informe diario para IT: documentos recibidos, firmados, entregados al HIS y pendientes por cada estado, con alerta si algo lleva más de 24 h sin entregar.»
   - **Estado (2026-11-29): Aplazada** (decisión sobre el HIS).

### Subdivisión

- **T-04.0** lo hace una persona (H-04) con una plantilla de preguntas preparada por el equipo.
- **T-04.2a**: interfaz `PatientIdentifier` y estrategias de nombre de archivo y API. **T-04.2b**: endpoint de lectura QR/DataMatrix.
- **T-04.5a** · Esquema: tabla `outbox`, trabajador, reintentos y cola de mensajes muertos.
- **T-04.5b**: `FolderConnector`.
- **T-04.5c**: `FhirConnector`, con test contra HAPI FHIR en contenedor.
- **T-04.5d**: `Hl7MdmConnector` con receptor MLLP simulado.
- **T-04.5e**: panel de IT de la bandeja de salida (pendientes, errores, reintentar).
- Aplazadas hasta que un cliente con HIS lo necesite (decisión sobre el HIS): T-04.0, T-04.2b, T-04.5a a T-04.5e y T-04.6.

### Pruebas en CI

- E2E: documento con NHC en el nombre → aparece en la tablet correcta → se firma → llega al servidor FHIR de prueba.
- Test de que un documento nunca aparece en la tablet de otro departamento.

## PD-05 Agente Windows: impresora virtual, identidad por equipo y servicio gestionado

**Prioridad: alta · Fase 1.** Cada PC debe tener su propia identidad revocable (certificado de cliente mTLS), una impresora virtual que guarde sin preguntar, y un agente instalado como servicio de Windows con MSI firmado y actualizaciones controladas.

### Problema

- «Imprimir a una carpeta» exige una impresora virtual con guardado automático; «Microsoft Print to PDF» pide nombre de archivo cada vez. No está documentado.
- Si la `AGENT_KEY` es compartida, un PC comprometido puede subir a cualquier bandeja y no se puede revocar un solo equipo.
- No consta cómo se instala como servicio, cómo se actualiza, ni cómo confía en el TLS del servidor.
- Un agente Node con `node agent.js` depende de que haya Node instalado y es fácil de manipular.

### Solución propuesta

1. **Impresora virtual**: instalar una impresora PDF con guardado automático en ruta fija (por ejemplo PDF24 o Bullzip en despliegue silencioso, o un puerto de impresora local apuntando a un archivo con controlador PostScript + Ghostscript). El instalador del agente la crea con nombre «Firma en tablet – {departamento}».
2. **Identidad por equipo**: registro del agente con un código de un solo uso (vida 15 min) generado por IT en el panel. En el registro el agente genera su par de claves (en el almacén de certificados de Windows, no exportable, con TPM si hay), envía una CSR y recibe un certificado de cliente firmado por la CA interna del sistema. Desde entonces se autentica con **mTLS**. IT ve la lista de agentes y puede revocar uno.
3. **Alcance mínimo**: cada certificado va ligado a un tenant y opcionalmente a una lista de departamentos; el servidor ignora el tenant que diga el agente y usa el del certificado.
4. **Servicio gestionado**: empaquetar el agente como ejecutable único (Node SEA, o reescribir en Go o .NET para un binario nativo más pequeño) instalado como servicio de Windows, con MSI firmado con certificado de código y despliegue por GPO o Intune.
5. **Robustez de la subida**: esperar a que el archivo esté completo (tamaño estable y apertura exclusiva), validar que es PDF, subir con hash SHA-256 e idempotencia, mover a `enviados/` o `errores/` y reintentar con cola local si el servidor no responde.
6. **Actualizaciones**: el servidor publica el manifiesto de la versión vigente firmado; el agente descarga, verifica firma y se actualiza en la ventana permitida.

### Desfases con el código (2026-11-29)

- La `AGENT_KEY` ya es por departamento, no global: el riesgo real es no poder revocar un solo PC.
- T-05.3: el agente usa `procesados/`, no `enviados/`, y ya espera a que el archivo esté completo.
- T-05.4: el repositorio usa `@yao-pkg/pkg`, no Node SEA (ADR-0005), y hoy no hay servicio sino un `.bat` en la carpeta Inicio. **Decidido (ADR-0005):** se sigue con Node, como servicio con WinSW y MSI.

### Tareas

1. **T-05.0 Reconocimiento.** Orden: «Documenta en docs/historial-tareas/T-05.0.md cómo se autentica hoy windows-agent (¿una AGENT\_KEY por PC, por tenant o global?), qué valida el backend, cómo detecta archivos completos y qué hace con errores.»
   - **Estado (2026-11-29): Hecha.** Ver `docs/historial-tareas/T-05.0.md`.
2. **T-05.1 CA interna de agentes y registro.** Orden: «En el backend, crea una CA intermedia de agentes (clave en Docker secret) y los endpoints `POST /api/v1/agents/enrollment-codes` (IT, devuelve código de un solo uso de 15 min) y `POST /api/v1/agents/enroll` (código + CSR → certificado de 1 año con tenantId y agentId en la extensión SAN URI). Modelo `Agent` con estado, última conexión, versión y hostname. Revocación desde el panel de IT.»
   - **Estado (2026-11-29): Parcial (implementada; falta verificarla en Docker).** Servicio `agent-ca.service.ts` (`@peculiar/x509` 1.14, MIT; se descartó la 3.x por ser solo ESM y no cargar en jest), `POST /api/v1/agents/enrollment-codes` (IT; código de 80 bits, 15 min, un solo uso, solo su hash en BD) y `POST /api/v1/agents/enroll` (CSR validada antes de consumir el código; consumo atómico; certificado de 1 año con `urn:clinicsign:tenant:<id>` y `urn:clinicsign:agent:<id>` en el SAN y sin copiar el sujeto de la CSR; RSA ≥ 2048 o EC P-256/P-384). Modelos `Agent` y `AgentEnrollmentCode` con RLS (migración `0006_agents`). Lista y revocación para el panel en `/api/settings/agents` (API interna: no están en el Anexo A, que no se cambia sin ADR). `authenticateAgentCertificate` ya existe para T-05.2b. **Decisión (2026-11-29, obonetm):** la CA de agentes la crea `setup-install.sh` (`scripts/agent-ca.sh`: EC P-384, pathlen 0, 10 años; nunca se regenera; también en `migrate-secrets.sh`), independiente de la CA del TLS (ADR-0004/PD-06), y se monta como secrets `agent_ca_key` y `agent_ca_cert` en el backend. El servicio acepta CA EC y RSA (comprobado con una CA EC P-384 sin BD). Sin verificar (sin Docker, bash ni openssl en este equipo): los scripts de shell, `docker compose up` y `verify-containers.sh`; `jest` del backend con PostgreSQL (la parte criptográfica sí se ejecutó sin BD).
   - Aceptación: test de registro, de código reutilizado (rechazado) y de agente revocado (rechazado en la siguiente subida).
3. **T-05.2 mTLS en el proxy.** Orden: «Configura nginx con `ssl_verify_client optional` solo en la ubicación `/api/v1/agents/upload`, pasando el certificado verificado al backend en una cabecera que el proxy sobrescribe siempre. El backend obtiene tenant y agente del certificado y comprueba que no está revocado. Elimina AGENT\_KEY tras un periodo de transición configurable.»
   - **Estado (2026-11-29): Parcial (implementada; falta verificarla en Docker).** `nginx-proxy.conf`: `ssl_client_certificate` = secret `agent_ca_cert` y `ssl_verify_client optional` a nivel de servidor (**desfase:** nginx no admite esa directiva dentro de un `location`; la exigencia real se aplica solo en `location = /api/v1/agents/upload`, que responde 401 si `variable ssl_client_verify` no es `SUCCESS`; tablets y navegadores no se ven afectados). Las cabeceras `X-Client-Cert` y `X-Client-Verify` las escribe nginx en esa ruta y las borra en todas las demás. Backend: `requireAgentCertificate` (`agent-cert-auth.ts`) valida otra vez CA, vigencia, SAN y agente ACTIVO con el mismo número de serie (revocación inmediata), ignora `X-Tenant-Id` y toma tenant y agente del certificado; `POST /api/v1/agents/upload` exige `Idempotency-Key` y detecta duplicados por `agentId` (ya no `originPc`); actualiza `lastSeenAt` y la versión (`X-Agent-Version`). Retirada progresiva: `AGENT_KEY_LEGACY_UNTIL` (fecha; pasada, la `AGENT_KEY` deja de autenticar; vacía = transición abierta). El proxy no tiene `CAP_DAC_OVERRIDE`: `agent_ca_cert` es 0644 (`secret-perms.sh`). **Falta:** que el agente use el certificado (cliente mTLS y registro desde el agente: T-05.4b) y una fecha real para `AGENT_KEY_LEGACY_UNTIL`. Sin verificar (sin Docker, bash ni PostgreSQL): la configuración de nginx (`nginx -t`), `docker compose up`, `verify-containers.sh` y `jest` con BD.
4. **T-05.3 Subida robusta.** Orden: «En windows-agent/, espera a tamaño estable durante 2 s y apertura exclusiva; valida la cabecera %PDF y un tamaño máximo; calcula SHA-256; sube con cabecera `Idempotency-Key`; mueve a `enviados/` o `errores/`; mantén una cola local persistente con reintentos. El backend rechaza duplicados por hash + agente.»
   - **Estado (2026-11-29): Hecha (T-05.3a y T-05.3b).** El agente comprueba tamaño estable, abre el archivo con un único descriptor (lectura/escritura), valida `%PDF-` y `MAX_PDF_BYTES`, calcula el SHA-256 y sube con `Idempotency-Key: sha256-<hex>`; cola persistente `.cola.json` (intentos y `Retry-After`); un 409 cuenta como entregado. El backend (migración `0005_document_content_hash`) recalcula el hash (422 si no coincide), y rechaza con 409 el mismo PDF del mismo agente dentro de `UPLOAD_DUPLICATE_WINDOW_MINUTES`. **Decisiones/desfases:** (1) «agente» es hoy `originPc` (el `agentId` del certificado llega con T-05.2b); (2) el rechazo se limita a una ventana (60 min) y solo con `Idempotency-Key`: un rechazo permanente impediría reimprimir un mismo formulario en blanco para otro paciente; (3) Node/Windows no ofrece apertura con bloqueo exclusivo: se mantiene el descriptor abierto y, si el spooler lo retiene, `EBUSY`/`EPERM` aplaza el archivo; (4) dos subidas simultáneas idénticas podrían pasar la comprobación (sin índice único por la ventana). Sin verificar en este entorno: `jest` del backend (sin Docker/PostgreSQL local); tsc, lint y tests del agente en verde.
5. **T-05.4 Empaquetado como servicio.** Orden: «Genera un ejecutable único con Node SEA, instálalo como servicio con WinSW o node-windows y crea un MSI con WiX que: instala el servicio, crea la impresora virtual con guardado automático en `C:\ProgramData\ClinicalPrintSign\spool\{tenant}`, pide el código de registro y confía en la CA interna. Documenta la instalación silenciosa por GPO e Intune.»
   - **Estado (2026-11-29): Parcial (todo escrito; falta probarlo en Windows con WiX y WinSW y con bioPDF instalado).** Se conserva `@yao-pkg/pkg` y `install.bat` (instalación anterior con `AGENT_KEY`). Nuevo: **identidad del agente** (`agent-identity.js`, `enroll-cli.js`): `windows-agent.exe --enroll <código>` genera la clave EC P-256 en el PC, pide el certificado y guarda la clave cifrada con DPAPI de máquina en `C:\ProgramData\ClinicalPrintSign\` con ACL solo para SYSTEM y `NT SERVICE\ClinicSignAgent` (ADR-0014, aceptada el 2026-11-29; **desfase:** el plan pedía almacén de Windows y TPM); con identidad el agente sube por mTLS a `/api/v1/agents/upload` y deja de necesitar `AGENT_KEY` y `TENANT_ID`. **Servicio (4a):** `installer/ClinicSignAgent.xml` (WinSW, cuenta virtual, reinicio al fallar) e `install-service.ps1` idempotente. **MSI (4b):** `installer/Product.wxs` (WiX v4: propiedades `SERVER_URL`, `ENROLLMENT_CODE` oculta, `CA_FILE`, `SPOOL_DIR`; instala el servicio antes de configurar y registrar, porque la cuenta virtual solo existe con el servicio) y `configure.ps1` (valida con lista blanca: rechaza HTTP y caracteres de inyección, comprobado). **Desfase:** la carpeta de impresión es única (`...\spool`), sin subcarpeta por departamento: el departamento lo fija el certificado. **Impresora virtual (ADR-0015, aceptado): bioPDF con licencia de cada hospital**, instalada por su IT antes del MSI; ClinicSign no instala ni redistribuye bioPDF ni Ghostscript. `printer-setup.js` (`windows-agent.exe --configure-printer --department <nombre>`, que el MSI lanza con la propiedad `DEPARTMENT`): si encuentra la impresora «PDF Writer - bioPDF», crea la cola «Firma en tablet - {departamento}» con su controlador y puerto y escribe su `global.ini` con las claves de la documentación de bioPDF (guardado sin diálogos en `SPOOL_DIR`, nombre `<basedocname>_<guid>.pdf`); si no está, sale con el código 3 (el MSI no falla y queda en el registro). Probado aquí: la lógica con tests (5), la validación de parámetros, la detección real con PowerShell (sin bioPDF: código 3 y nada creado). **Sin verificar con bioPDF instalado:** que la cola nueva lea el `global.ini` de su propio nombre, el nombre exacto de la impresora y su controlador (se comprueba en el PC piloto; ver la guía). **Runner (4c):** `.github/workflows/windows-agent-msi.yml` (manual o etiqueta `agent-v*`, no en las PR) y `installer/build-msi.ps1`; firma solo si existen `CODE_SIGN_PFX_*` (H-07); falta fijar la variable `WINSW_SHA256` y `UPDATE_PUBLIC_KEY_PEM`. **Guía (4d):** `docs/GUIA_DESPLIEGUE_AGENTE.md`. **Probado en Windows de desarrollo:** DPAPI (cifrado y descifrado), ACL con `icacls`, validación de `configure.ps1`, el arranque del agente y 39 tests del agente. **Sin verificar:** compilar el MSI, WinSW real y la cuenta virtual, el ejecutable `pkg` con `@peculiar/x509` y `update-key.pem`, el job de GitHub Actions y GPO/Intune.
6. **T-05.5 Actualización firmada.** Orden: «Añade `GET /api/v1/agents/manifest` (versión, URL, sha256, firma Ed25519). El agente comprueba cada 6 h, verifica la firma con una clave pública incrustada y se actualiza fuera del horario configurado como crítico.»
   - **Estado (2026-11-30): Parcial (5a y 5b implementadas; falta verificar 5a con BD en Docker y 5b con WinSW y el ejecutable `pkg`).** `GET /api/v1/agents/manifest` (mTLS, mismo `requireAgentCertificate` que la subida; nginx lo expone junto a `/upload`) sirve `agent-manifest.json` del directorio de descargas: `{payload, signature}` con firma Ed25519 sobre los bytes exactos de `payload` (versión, url relativa, sha256, tamaño, `critical`). **Desfase con el plan:** el servidor no firma, solo publica: la clave privada Ed25519 queda fuera del servidor (`windows-agent/tools/sign-manifest.js`, en la publicación o la CI; secreto de H-07) para que comprometer el servidor no permita fabricar una actualización. `windows-agent/manifest-verify.js` (verificación con la clave pública, sin dependencias) tiene 5 tests. **T-05.5b (actualizador, `updater.js`):** cada 6 h pide el manifiesto por mTLS, verifica la firma, exige versión **estrictamente mayor** (no baja de versión), descarga con límite de tamaño y comprueba tamaño y SHA-256, y sustituye el ejecutable renombrándolo (`.old`, que Windows sí permite con el exe en uso) y sale con el código 75 para que WinSW lo reinicie. Fuera del horario bloqueado (`UPDATE_BLOCKED_HOURS`, 07:00-20:00 por defecto); una actualización marcada `critical` se aplica siempre. Sin `update-key.pem` o con `AGENT_AUTO_UPDATE=false` queda desactivado. 10 tests en Windows de desarrollo (incluida la sustitución real del archivo). **Sin verificar:** el ciclo completo con el servicio de WinSW y el ejecutable `pkg`.
7. **T-05.6 Panel de agentes.** Orden: «En el panel de IT, lista de agentes con estado, última conexión, versión y botones de revocar y generar código. Alerta si un agente lleva más de 24 h sin conectar en horario laboral.»
   - **Estado (2026-11-29): Hecha.** `AgentsPanel.tsx` (IT → Integraciones): lista con estado, última conexión y versión, «Generar código de registro» (se muestra una vez, 15 min) y «Revocar» con confirmación. El backend (`GET /api/settings/agents`) marca `offline` (activo y más de 24 h sin conectar; si nunca conectó, desde el registro) y `alert` solo en horario laboral (lunes a viernes, 07:00–20:00 en `DISPLAY_TIMEZONE`; el horario es fijo en código, sin variable nueva). Tests: `t05-6-agents-panel.test.tsx` (6) y `t05-6-agent-status.test.ts`. El panel de la clave por departamento sigue hasta retirar la `AGENT_KEY`.

### Subdivisión

- **T-05.2a**: mTLS opcional en nginx solo en la ruta de subida, cabecera sobrescrita siempre. **T-05.2b**: lectura del certificado, comprobación de revocación y retirada progresiva de AGENT\_KEY.
- **T-05.3a**: detección de archivo completo, validación, cola local, subida idempotente. **T-05.3b**: rechazo de duplicados por hash y agente.
- **T-05.4a**: ejecutable único con Node SEA y servicio de Windows (WinSW).
- **T-05.4b**: MSI con WiX que instala el servicio, crea la impresora virtual con guardado automático y pide el código de registro.
- **T-05.4c**: job de compilación y firma del MSI en un runner Windows de GitHub Actions (la firma de código real la configura una persona, H-07).
- **T-05.4d**: guía de despliegue silencioso por GPO e Intune.
- **T-05.5a**: endpoint del manifiesto firmado. **T-05.5b**: actualizador que verifica la firma.

### Pruebas en CI

- Tests del flujo de registro y revocación con certificados de prueba.
- Test de que un agente del tenant A no puede subir al tenant B aunque lo pida en el cuerpo.
- Build del ejecutable en un runner Windows de GitHub Actions.

## PD-06 TLS con PKI interna y confianza en tablets

**Prioridad: alta · Fase 1.** El servidor debe usar un certificado emitido por la CA corporativa del hospital (o una CA interna propia del sistema), distribuido a tablets y PC por su MDM, nunca un autofirmado.

### Problema

Service workers, WebCrypto e IndexedDB persistente exigen un contexto seguro. Con un certificado autofirmado, iPadOS y Android muestran avisos, el service worker puede no registrarse y el modo offline falla de forma intermitente. Además, enseña al personal a aceptar avisos de certificado, lo que facilita un ataque de intermediario.

### Solución propuesta

1. **Opción preferida**: certificado de servidor emitido por la CA de Active Directory (AD CS) del hospital para un nombre DNS interno (`firma.hospital.local` o mejor un subdominio real `firma.int.hospital.es`). Las tablets y PC ya confían en esa CA si están gestionadas.
2. **Opción alternativa**: CA interna propia del sistema (step-ca en contenedor) con emisión automática por ACME y renovación cada 60-90 días. El perfil de confianza de la raíz se distribuye por MDM (Intune, Jamf, Workspace ONE): perfil `.mobileconfig` en iPad y certificado de CA de usuario o de sistema en Android Enterprise.
3. **Configuración TLS**: solo TLS 1.2 y 1.3, suites modernas (perfil «intermediate» de Mozilla), HSTS sin `preload` (dominio interno), OCSP stapling si la CA lo ofrece.
4. **Tablets gestionadas en modo quiosco** por MDM: PWA fijada, sin acceso a otras apps, borrado remoto.
5. **Alertas de caducidad** del certificado a 30 y 7 días.

### Desfases con el código (2026-11-29)

- T-06.1 (resuelto el 2026-11-30): el bind mount con nombres fijos pasa a Docker secrets y el autofirmado solo sale con `--dev-selfsigned`. La cadena va en el mismo `tls_cert` (no hay `TLS_CHAIN_FILE` aparte). ADR-0004 (aceptado: AD CS si existe; si no, step-ca) afecta a T-06.2, no a T-06.1.
- T-06.5: el aviso del certificado de sello ya existía (log, 30 días); se amplía a TLS y CA de agentes, a 7 días y al panel. El correo SMTP queda pendiente de decisión.

### Tareas

1. **T-06.1 Certificados configurables.** Orden: «Haz que el proxy cargue `TLS_CERT_FILE`, `TLS_KEY_FILE` y `TLS_CHAIN_FILE` desde Docker secrets. `setup-install.sh` solo genera autofirmados con la bandera `--dev-selfsigned` y avisa en rojo de que no es apto para producción. El backend expone en el endpoint de salud si el certificado es autofirmado y cuántos días le quedan.»
   - **Estado (2026-11-30): Hecha (falta probarla en Docker).** Docker secrets `tls_cert` (cadena completa, público, 644; proxy y backend) y `tls_key` (root, 600; solo el proxy), creados o copiados por `scripts/tls-cert.sh` desde `setup-install.sh` y `migrate-secrets.sh` (de `SSL_CERTS_PATH/cert.pem` y `key.pem` en instalaciones anteriores). El autofirmado solo con `setup-install.sh --dev-selfsigned` (397 días, con SAN y aviso en rojo); sin certificado el instalador para y explica qué falta. `/api/health/details` informa del TLS (autofirmado, días restantes) y de la CA de agentes (`services/server-certificates.service.ts`, `crypto.X509Certificate`); un TLS autofirmado, ilegible o caducado degrada el estado (207). **Desfase con la orden:** no hay `TLS_CHAIN_FILE` aparte: la cadena va en el mismo `tls_cert` (lo que espera `ssl_certificate` de nginx); `TLS_CERT_FILE` es la ruta que lee el backend. `SSL_CERTS_PATH` sigue montado solo para la verificación pública opcional.
2. **T-06.2 Perfil ACME opcional.** Orden: «Añade un perfil de compose `pki` con smallstep/step-ca y un contenedor de renovación (step CLI o certbot con servidor ACME propio) que renueve y recargue nginx sin corte (`nginx -s reload`). Documenta cómo exportar la raíz para el MDM.»
   - **Estado (2026-11-30): Aplazada (fuera del piloto, decisión del 2026-11-30).** Ya no está bloqueada: ADR-0004 aceptado (AD CS del hospital si existe; si no, step-ca). Para el piloto se usa el certificado de la CA del hospital.
3. **T-06.3 Endurecimiento TLS.** Orden: «Aplica en nginx el perfil intermediate de Mozilla, HSTS max-age=31536000 sin preload, desactiva TLS 1.0/1.1, añade OCSP stapling condicional. Añade a verify-containers.sh una prueba con `openssl s_client` que falle si se negocia un protocolo o suite débil.»
   - **Estado (2026-11-30): Hecha (falta probarla en Docker).** Perfil intermediate de Mozilla sin las suites DHE (exigirían dhparam; ECDHE cubre a los clientes soportados): solo TLS 1.2/1.3, en 1.2 solo ECDHE con AEAD, `ssl_prefer_server_ciphers off`, sesiones sin tickets. HSTS de un año sin preload. OCSP stapling con verificación y `resolver` de Docker: se usa si el certificado indica un respondedor (con un autofirmado nginx lo ignora con un aviso). `verify-containers.sh` prueba con `openssl s_client` desde el host TLS 1.2 y 1.3 y que se rechazan TLS 1.0/1.1 y suites débiles en 1.2 (CBC, RSA estático, 3DES), y avisa de un autofirmado o de menos de 30 días. Test estático de la configuración en `t06-server-tls.test.ts`.
4. **T-06.4 Guía de MDM.** Orden: «Redacta docs/GUIA\_MDM\_TABLETS.md: distribución de la raíz en iPadOS y Android Enterprise, modo quiosco con la PWA, políticas de bloqueo y borrado remoto, y comprobación de que el service worker se registra.»
   - **Estado (2026-11-30): Hecha (la valida IT en tablets reales: H-05).** `docs/GUIA_MDM_TABLETS.md`: exportar la raíz, distribuirla en iPadOS y Android Enterprise, quiosco, bloqueo y borrado remotos, comprobaciones (sin aviso de certificado, service worker activo, firma sin conexión) y renovación.
5. **T-06.5 Alertas de caducidad.** Orden: «Añade un trabajo diario que compruebe la caducidad del certificado TLS, de los certificados de sello por tenant y de la CA de agentes, y notifique a IT a 30 y 7 días (correo SMTP interno y aviso en el panel).»
   - **Estado (2026-11-30): Parcial (falta el correo SMTP).** El cron diario de las 7:00 revisa también el TLS y la CA de agentes (`checkServerCertificates`): aviso en el log a 30 días y error a 7 o menos, caducado o ilegible, y aviso si el TLS es autofirmado; los de sello por departamento pasan a error a 7 días. El panel de IT muestra un aviso (ámbar a 30 días, rojo a 7, caducado, ilegible o autofirmado) con `/api/health/details` (`ServerCertificatesBanner`). **Falta:** el correo SMTP interno, pendiente de decisión (no hay servicio de correo en el backend; exigiría una dependencia nueva y su configuración).

### Pruebas en CI

- E2E de Playwright contra un certificado emitido por una CA de test en la que el navegador confía, comprobando el registro del service worker.
- Escaneo TLS automático del proxy.

## PD-07 Modo offline seguro

**Prioridad: media · Fase 2.** El modo offline debe guardar en la tablet solo lo imprescindible, cifrado y con caducidad, y el servidor debe resolver cualquier conflicto al sincronizar sin aceptar nunca una firma sobre un documento anulado o modificado.

### Problema

- PDF clínicos y metadatos de paciente en IndexedDB de una tablet compartida: si se roba o se pasa a otro turno, quedan expuestos.
- Un documento puede anularse en el PC mientras la tablet está sin red y firmarse igualmente.
- La hora de una firma offline viene del reloj de la tablet, que puede estar mal o manipulado.

### Solución propuesta

1. **Cifrado en reposo en la tablet**: los PDF y metadatos cacheados se cifran con AES-GCM usando una clave de dispositivo no extraíble (WebCrypto `extractable:false`, guardada en IndexedDB como `CryptoKey`), envuelta a su vez por una clave derivada del PIN de sesión. Al cerrar sesión o caducar se borra todo.
2. **Caché mínima y con caducidad**: solo se descargan para offline los documentos asignados a esa tablet, con un máximo configurable (por ejemplo 20) y caducidad (por ejemplo 8 h, un turno). El vector biométrico nunca se guarda sin cifrar (ya cifrado con la pública, PD-01).
3. **Control de versiones optimista**: cada documento tiene `version` y `sha256`. La firma offline incluye ambos. Al sincronizar, el servidor solo acepta la firma si el documento sigue en estado firmable y con el mismo hash; si no, la marca como `CONFLICTO`, avisa al profesional y conserva la evidencia en auditoría.
4. **Tiempo fiable**: la hora legal es la del sello de tiempo de la TSA al sellar (PD-03). La hora de la tablet se guarda como «hora declarada» junto al desfase medido respecto al servidor en la última conexión. Si el desfase supera 5 minutos, la tablet no permite firmar offline.
5. **Ventana offline limitada**: si la tablet lleva más de N horas sin contactar con el servidor, bloquea la firma y pide reconexión.
6. **Borrado remoto**: el servidor puede marcar una tablet como revocada; en la siguiente conexión se borra todo lo local. Para robo sin conexión, se cubre con el borrado del MDM (PD-06).

### Desfases con el código (2026-11-29)

- IndexedDB ya no guarda PDF ni metadatos de paciente (tabla `documents` retirada) y el service worker no cachea `/api`: lo único local es la cola de firmas, que es lo que hay que cifrar (T-07.1).
- T-07.2 no encaja: no hay nada descargado para offline. **Decidido:** el modo offline solo encola firmas; T-07.2 se reduce a límites de la cola (número de firmas y tiempo máximo sin sincronizar).
- T-07.5: el modelo `Device` y el bloqueo ya existen; falta la reacción de la tablet.
- Al cerrar sesión se borran las firmas pendientes (`db.ts`): choca con el objetivo de 8 h offline si la tablet cambia de profesional. **Decidido:** las firmas pendientes se conservan cifradas y se envían al volver la red aunque cambie el turno; solo se borran al revocar la tablet. **ADR-0016 (aceptado el 2026-11-30):** en lugar de la clave del dispositivo envuelta con el PIN de T-07.1, la cola se sella para el servidor (la tablet no puede abrirla) y la sesión del profesional viaja dentro del sobre, con una ventana de 12 h.

### Tareas

1. **T-07.0 Reconocimiento.** Orden: «Documenta en docs/historial-tareas/T-07.0.md qué guarda hoy Dexie (tablas, campos), si cifra algo, cuándo borra, y cómo sincroniza la cola offline (orden, reintentos, conflictos).»
   - **Estado (2026-11-29): Pendiente.** Lo esencial ya se sabe (ver Desfases): solo se guarda en local la cola de firmas.
2. **T-07.1 Almacén cifrado.** Orden: «En frontend-tablet/, crea un módulo `secureStore` sobre Dexie que cifre con AES-256-GCM cada registro usando una clave de dispositivo no extraíble, envuelta con una clave derivada del PIN (PBKDF2-SHA256, 600.000 iteraciones, o Argon2id vía WASM). Migra todas las tablas con datos clínicos a `secureStore`. Al cerrar sesión, caducar o recibir revocación: borrado de la BD y de la clave.»
   - **Estado (2026-11-30): Hecha según el ADR-0016 (falta probarla en tablets reales y en Docker).** `frontend-tablet/src/lib/offline-queue.ts` sella cada firma pendiente (AES-256-GCM con clave nueva + RSA-OAEP-256 con la clave pública de la cola; AAD con departamento, documento e id de firma); en IndexedDB solo quedan documento, departamento, fecha, reintentos y el token de dispositivo (que ya está en localStorage). El JWT y la firma van dentro del sobre. Backend: secreto `offline_queue_key` (RSA-4096, `scripts/offline-queue-key.sh`, nunca se regenera), `GET /api/documents/offline-key` y `POST /api/documents/:id/sign-sealed` (`services/offline-queue.service.ts`): abre el sobre, valida el JWT del sobre (auténtico, mismo departamento, profesional con rol de firma y emitido hace menos de `OFFLINE_SIGNATURE_MAX_HOURS`, 12 h; se admite aunque caducara o se cerrara la sesión) y firma con las mismas reglas que una firma normal. Cerrar sesión ya no borra las firmas selladas; las de una versión anterior en claro se sellan al volver la red. **Desfase con la orden:** no hay clave envuelta con el PIN ni `secureStore` genérico (ADR-0016). Tests: `t07-sealed-signature.test.ts` (backend) y `offline-queue.test.ts`, `signature-sync.test.ts` (tablet).
   - Aceptación: test Vitest que inspecciona IndexedDB y no encuentra texto en claro de un PDF ni del nombre del paciente.
3. **T-07.2 Límites de caché.** Orden: «Añade configuración por tenant `offlineMaxDocuments`, `offlineTtlHours` y `offlineMaxHoursWithoutSync`. El service worker y la cola respetan los límites y purgan lo caducado al iniciar y cada 15 min.»
   - **Estado (2026-11-29): Pendiente.** Hay que redefinirla: hoy no se descarga ni se cachea nada para offline.
4. **T-07.3 Sincronización con conflictos.** Orden: «El envío de una firma incluye `documentVersion`, `documentSha256`, `deviceTime` y `clockSkewMs`. El backend acepta solo si el documento está en estado firmable y coinciden versión y hash; si no, responde 409 con motivo y la tablet muestra el conflicto. Toda decisión se audita. La operación es idempotente por id de firma.»
   - **Estado (2026-11-30): Parcial.** Ya se envía `version` y el servidor responde 409 (`signature.service.ts`); el service worker pasa los 4xx a conflictos. **Idempotencia por id de firma hecha** (ADR-0016): `Document.offlineSignatureId` (migración 0007) y un reenvío del mismo sobre responde 200 `alreadyApplied`. Falta `documentSha256` fuera del sobre biométrico, `deviceTime`/`clockSkewMs`, estado `CONFLICTO` y los tests de documento anulado, reemplazado y desfase.
   - Aceptación: tests para documento anulado, documento reemplazado, firma duplicada y desfase excesivo.
5. **T-07.4 Desfase de reloj.** Orden: «En cada conexión, la tablet mide el desfase con la cabecera Date del servidor (o un endpoint `/api/time`) y lo guarda. Si supera 5 minutos, desactiva la firma offline y lo muestra.»
   - **Estado (2026-11-29): Pendiente.**
6. **T-07.5 Revocación de dispositivo.** Orden: «Añade el modelo `Device` (registro de tablet, última conexión, estado) y la acción «revocar» en el panel de IT; la tablet revocada borra todo al reconectar y vuelve a la pantalla de registro.»
   - **Estado (2026-11-30): Hecha (falta probarla en tablets reales).** Con un 403 `DEVICE_BLOCKED` de la API (interceptor de `api.ts`) o del service worker al sincronizar, la tablet borra la cola y los conflictos, la caché, desempareja el departamento y vuelve a la entrada (`lib/device-blocked.ts`).

### Pruebas en CI

- E2E de Playwright con red cortada: firmar offline, anular el documento en el servidor, reconectar y comprobar el conflicto.
- Test de que tras cerrar sesión IndexedDB queda vacía.

## PD-08 Auditoría encadenada anclada externamente

**Prioridad: media · Fase 2.** La cabeza de la cadena de auditoría debe sellarse periódicamente con la TSA y copiarse a un almacén de solo anexión fuera del servidor, para que nadie con acceso a la BD pueda reescribir el historial sin que se note.

### Problema

Una cadena de hash detecta cambios sueltos, pero quien tenga escritura en la BD puede borrar o modificar un registro y recalcular toda la cadena desde ahí. Sin un ancla externa, la cadena reescrita es indistinguible de la original.

### Solución propuesta

1. **Árbol de Merkle por lotes**: cada hora (o cada N eventos) se calcula la raíz Merkle de los eventos nuevos, encadenada con la raíz anterior.
2. **Sello de tiempo RFC 3161** de cada raíz con la TSA (la misma de PD-03). El token se guarda junto a la raíz.
3. **Copia fuera del servidor**: las raíces y sus tokens se envían a un destino de solo anexión: syslog remoto o SIEM del hospital, y opcionalmente un bucket S3 compatible con Object Lock (modo compliance).
4. **Permisos en BD**: el rol de aplicación solo puede hacer `INSERT` en la tabla de auditoría (sin `UPDATE` ni `DELETE`), con un trigger que lo garantiza.
5. **Verificador independiente**: una herramienta de línea de comandos que, dada la exportación y las raíces externas, verifica toda la cadena sin depender del servidor.
6. **Contenido de los eventos**: quién (usuario, rol, dispositivo), qué (acción, recurso, hash del documento), cuándo (hora del servidor) y desde dónde (IP, agente), sin datos clínicos en claro.

### Desfases con el código (2026-11-29)

- La tabla real es `AuditLog` con cadena por departamento (`chainSeq`), no `audit_events` con un `seq` global. **Decidido:** una raíz Merkle por departamento.
- T-08.3: el motor usa el prefijo `/api/pdf/*` con `X-Engine-Key` (no `/tsa/timestamp`), y el syslog ya existe en `siem.service`: ampliarlo con TLS en lugar de crear `AUDIT_ANCHOR_SYSLOG`.

### Tareas

1. **T-08.1 Solo anexión.** Orden: «En una migración de PostgreSQL, revoca UPDATE y DELETE sobre `audit_events` a `app_user` y añade un trigger BEFORE UPDATE OR DELETE que lance error. Añade una columna `seq` bigserial única para detectar huecos.»
   - **Estado (2026-11-29): Pendiente.** Requiere PostgreSQL. La tabla real es `AuditLog`, con cadena por departamento (`chainSeq`).
   - Aceptación: test que intenta modificar y borrar como app\_user y falla.
2. **T-08.2 Lotes Merkle.** Orden: «Crea el trabajo `audit-anchor` que cada hora toma los eventos con seq mayor que el último anclado, calcula la raíz Merkle (SHA-256, formato RFC 6962), la encadena con la raíz anterior y la guarda en `audit_anchors` con rango de seq.»
   - **Estado (2026-11-29): Pendiente.** Hoy la guía de IT pide anotar la cabeza de la cadena a mano.
3. **T-08.3 Sello de tiempo y envío externo.** Orden: «Pide al motor un token RFC 3161 de la raíz (endpoint nuevo `/tsa/timestamp`). Envía raíz, rango y token por syslog TLS (RFC 5425) al destino `AUDIT_ANCHOR_SYSLOG`, y opcionalmente a S3 con Object Lock (`AUDIT_ANCHOR_S3_*`). Reintenta y alerta si falla.»
   - **Estado (2026-11-29): Parcial.** Ya hay envío a SIEM por syslog RFC 5424 en UDP/TCP sin TLS (`siem.service.ts`) y el motor sabe pedir sellos de tiempo (`build_timestamper()`). Falta el endpoint de sello, syslog TLS, S3 con Object Lock y alertas.
4. **T-08.4 Verificador.** Orden: «Crea tools/audit-verify (Python, sin dependencias del servidor) que lea una exportación JSONL de eventos y la lista de anclas, recalcule hashes y raíces, verifique los tokens TSA y produzca un informe con el primer punto de ruptura si lo hay.»
   - **Estado (2026-11-29): Pendiente.**
   - Aceptación: tests con exportación íntegra, con un evento alterado, con un evento borrado y con la cadena recalculada sin ancla (debe detectarse).
5. **T-08.5 Exportación firmada.** Orden: «La exportación de auditoría desde el panel de IT incluye eventos, anclas y un manifiesto firmado con el certificado del departamento.»
   - **Estado (2026-11-29): Parcial.** Exportación CSV con `chainSeq` y `hash` (máx. 10 000, auditada). Falta `prevHash`, anclas y manifiesto firmado.

### Pruebas en CI

- Ciclo completo: generar eventos, anclar con TSA de test, exportar, alterar y verificar que se detecta.

## PD-09 Detalles menores: credenciales iniciales, dependencias y E2E

**Prioridad: baja · Fase 1 (son tareas cortas).** Tres arreglos pequeños que cierran huecos de seguridad y de calidad.

### Desfases con el código (2026-11-29)

- T-09.1: el 2FA TOTP y el cambio obligatorio de credenciales ya existen; lo que falta es dejar de imprimirlas y el `/setup` con token.
- T-09.4: los logs JSON con pino ya existen; falta la correlación con motor y agente y las métricas.

### Credenciales iniciales en el log

**Solución:** sustituir las credenciales escritas en el log por un asistente de primer arranque. El backend genera un token de configuración de un solo uso (vida 1 h), lo escribe en un archivo con permisos 0600 dentro de `secrets/` y no en el log. La primera visita a `/setup` pide ese token y obliga a crear el SuperAdmin con contraseña robusta y segundo factor (TOTP).

1. **T-09.1** Orden: «Elimina cualquier escritura de credenciales en logs. Implementa `/setup` con token de un solo uso leído de `secrets/first-run-token` (0600). Tras crear el SuperAdmin, borra el token y deshabilita `/setup`. Añade TOTP (RFC 6238) obligatorio para SuperAdmin e IT, con códigos de recuperación.»
   - **Estado (2026-11-30): Hecha (falta probar el primer arranque en Docker).** Ningún secreto inicial va al log: la siembra (`seed/initial-data.ts`) ya no devuelve ni imprime secretos; el departamento por defecto y el perfil IT nacen con secretos aleatorios que nadie conoce y el SuperAdmin no se crea (salvo demo o `SUPERADMIN_INITIAL_PASSWORD`). `setup-install.sh` (y `migrate-secrets.sh` en las actualizaciones) crea `secrets/first_run_token` (0600, `scripts/first-run-token.sh`), montado como Docker secret (`FIRST_RUN_TOKEN_FILE`). `GET/POST /api/setup` (`services/first-run-setup.service.ts`) y la pantalla `/setup` de la tablet: con el token (comparación en tiempo constante, 1 h desde que se escribe el archivo, `--renew` para otro) se crean el SuperAdmin y se fijan la contraseña del departamento y el PIN de IT en una transacción con cerrojo; en cuanto hay SuperAdmin, 404 para siempre. Auditado como `SECRET_CHANGED` sin secretos. **Desfases con la orden:** el backend no borra el token (es un Docker secret de solo lectura; `/setup` queda deshabilitado al existir el SuperAdmin) y el TOTP sigue obligatorio solo con `ADMIN_2FA_REQUIRED=true` (activarlo por defecto obligaría a todas las instalaciones existentes; decisión del 2026-11-30). Tests: `t09-1-first-run-setup.test.ts` (sin secretos en la salida, token ausente, caducado o incorrecto, secretos débiles, éxito y 404 después), `c3-initial-credentials` y Vitest de la pantalla.
   - Aceptación: test que busca patrones de contraseña en la salida de logs del primer arranque y no encuentra nada; test de `/setup` ya usado (404).

### Dependencias con `--legacy-peer-deps`

**Solución:** resolver los conflictos de peer dependencies con React 19 en lugar de ocultarlos, y fijar versiones.

1. **T-09.2** Orden: «En frontend-tablet/, ejecuta `npm install` sin `--legacy-peer-deps`, identifica cada paquete que pide React 18, actualízalo a una versión compatible o sustitúyelo, y documenta en el PR los que no tengan alternativa (con `overrides` explícitos y justificados). Usa `npm ci` en CI y Docker. Activa Renovate o Dependabot con agrupación semanal.»
   - **Estado (2026-11-30): Hecha.** No había ningún conflicto real de peer dependencies (ningún paquete pide React 18): `npm install` sin la bandera resuelve sin errores y el `package-lock.json` solo cambia en metadatos (`engines`, dos paquetes de tipos `devOptional`). Sin `overrides`. `--legacy-peer-deps` retirado de `ci.yml`, `frontend-tablet/Dockerfile`, README, guía de pruebas y `docs/LICENCIAS.md`; README con `npm ci`. Dependabot (`.github/dependabot.yml`): npm (backend, tablet, agente, E2E, SDK), pip (motor y herramienta del custodio), imágenes Docker y GitHub Actions, semanal (lunes) y agrupando menores y parches en una PR por ecosistema; las mayores llegan aparte. **Sin verificar en local:** `npm ci` desde cero en este equipo (un servidor Vite en marcha bloqueaba un binario); lo verifica la CI.
   - Aceptación: `npm ci` sin banderas funciona; README actualizado.

### E2E solo a mano

**Solución:** ejecutar Playwright en cada PR (subconjunto rápido de humo) y la suite completa cada noche, con informe y trazas guardadas.

1. **T-09.3** Orden: «Divide los tests de e2e-tests/ en etiquetas `@smoke` (menos de 5 minutos) y completos. En ci.yml, ejecuta `@smoke` en cada PR levantando el stack con docker compose y `SEED_DEMO=true`. Añade un workflow programado nocturno con la suite completa y la integración con TSA simulada (toxiproxy). Guarda el informe HTML y las trazas como artefactos. Notifica fallos al canal del equipo.»
   - **Estado (2026-11-30): Hecha (falta la primera ejecución en la CI).** Workflow reutilizable `.github/workflows/e2e.yml` (un solo job, sin duplicar pasos): `ci.yml` lo llama en cada PR con `--grep @smoke` solo si cambian backend, tablet o motor y sus jobs no fallaron (job `E2E de humo`), y con la suite completa en la ejecución manual con `e2e`; además se programa de lunes a viernes por la noche con la suite completa. Seis pruebas `@smoke` (sesión de IT, salud, bloqueo perimetral, login de IT y el ciclo completo de ingesta, firma y sellado). Informe HTML y trazas (`test-results`, traza en el primer reintento) como artefactos 7 días; reporter `list` en la CI. **Desfases con la orden:** la integración con la TSA simulada (toxiproxy) no se incluye en el nocturno (el E2E corre con `ENABLE_TSA=false`; queda con T-03.2) y no hay canal del equipo: los fallos del programado los avisa GitHub por correo.

### Otras mejoras de cierre recomendadas

1. **T-09.4 Observabilidad.** Orden: «Añade logs estructurados JSON (pino) con id de correlación de extremo a extremo (agente → backend → motor), métricas Prometheus (`/metrics` solo en la red interna: documentos por estado, latencia de sellado, errores TSA, cola outbox) y un perfil compose `observability` con Prometheus, Grafana y Loki.»
   - **Estado (2026-11-30): Aplazada (fuera del piloto, decisión del 2026-11-30).** Ya hay logs JSON con pino y `X-Request-Id` en el backend. Falta propagar el id al motor y al agente, `/metrics` y el perfil `observability`.
2. **T-09.5 SBOM y escaneo de imágenes.** Orden: «Genera SBOM CycloneDX de los tres servicios en CI y escanea las imágenes con Trivy, fallando con vulnerabilidades críticas corregibles. Firma las imágenes con cosign.»
   - **Estado (2026-11-30): Aplazada (fuera del piloto, decisión del 2026-11-30).**

## PD-10 Cumplimiento RGPD y ENS

**Prioridad: alta · Fases 0 a 3 (en paralelo).** La biometría de firma es un dato de categoría especial (RGPD art. 9) y, en un hospital público, el sistema debe cumplir el Esquema Nacional de Seguridad (RD 311/2022) en categoría MEDIA como mínimo. El código puede facilitar el cumplimiento, pero buena parte es documentación y proceso.

### Qué hace falta

| Ámbito | Entregable | Responsable |
| --- | --- | --- |
| Base jurídica y finalidad | Registro de actividades de tratamiento con la firma biométrica como actividad propia | DPD del hospital, con apoyo del proveedor |
| Evaluación de impacto | EIPD (art. 35) específica de la biometría: necesidad, proporcionalidad, riesgos y medidas | DPD + proveedor |
| Información al paciente | Texto informativo en la tablet antes de firmar, y alternativa de firma no biométrica | Hospital; el producto lo permite configurar |
| Conservación y supresión | Plazos por tipo documental y purga automática de lo que no deba conservarse | Producto (configurable) |
| Encargo de tratamiento | Contrato art. 28 entre hospital y proveedor si este da soporte | Legal |
| ENS | Declaración o certificación de conformidad, análisis de riesgos (MAGERIT/PILAR), política de seguridad | Proveedor + hospital |
| Producto | Guía de configuración segura y matriz de medidas ENS cubiertas | Proveedor |

### Desfases con el código (2026-11-29)

- T-10.3 ya está hecha y T-10.2 no necesita el modelo de paciente: sus dependencias de T-04.1 sobran.
- T-10.5 pide `docs/EIPD_BORRADOR.md`; ya existe `docs/EIPD_FIRMA_BIOMETRICA.md`.
- T-10.1: el «tipo documental» no existe en el esquema (lo más cercano es la plantilla) y la purga actual anonimiza para no romper la cadena; **decidido:** purgar es anonimizar (se borran el PDF y los datos personales y queda un registro mínimo con la huella), como hoy.

### Tareas

1. **T-10.1 Retención configurable.** Orden: «Añade políticas de retención por tenant y tipo documental (`retentionYears`, acción al vencer: purgar o exportar y purgar). Un trabajo diario aplica las políticas, registra en auditoría cada supresión con el hash del documento y nunca borra documentos con bloqueo legal (`legalHold`).»
   - **Estado (2026-11-29): Parcial.** `RETENTION_YEARS` global con purga diaria que anonimiza y audita (`cron.service.ts`). Falta por departamento y tipo documental, exportar y purgar, `legalHold` y el hash del documento en `DOCUMENT_PURGED`.
2. **T-10.2 Información y alternativa.** Orden: «Permite por plantilla mostrar un texto informativo de protección de datos antes de la firma, registrar que se mostró, y ofrecer la opción de firma sin captura biométrica (solo imagen), que se refleja en los metadatos del PDF.»
   - **Estado (2026-11-29): Parcial.** Texto informativo por departamento (no por plantilla) y su huella en las evidencias. Falta por plantilla y la firma sin biometría elegida a propósito y reflejada en el PDF.
3. **T-10.3 Derechos de los interesados.** Orden: «Añade en el panel de IT la búsqueda por NHC de todos los documentos de un paciente y la exportación de sus datos (acceso, art. 15), con registro en auditoría.»
   - **Estado (2026-11-29): Hecha.** Búsqueda por NHC o DNI, exportación ZIP auditada y con límite de peticiones (`data-subject.routes.ts`, `DataSubjectRights.tsx`).
4. **T-10.4 Matriz ENS.** Orden: «Redacta docs/ENS\_MATRIZ.md con cada medida del anexo II del RD 311/2022 aplicable a categoría MEDIA, indicando si la cubre el producto (con referencia al código o configuración), el hospital o ambos. Redacta también docs/GUIA\_CONFIGURACION\_SEGURA.md.»
   - **Estado (2026-11-29): Pendiente.**
   - Aceptación: revisión por un consultor ENS humano.
5. **T-10.5 Borrador de EIPD.** Orden: «Redacta un borrador de EIPD en docs/EIPD\_BORRADOR.md siguiendo la guía de la AEPD: descripción del tratamiento, flujo de datos, necesidad y proporcionalidad, riesgos y medidas (con referencia a PD-01, PD-07 y PD-08). Marca claramente que lo debe validar el DPD del hospital.»
   - **Estado (2026-11-29): Hecha.** Existe como `docs/EIPD_FIRMA_BIOMETRICA.md` (borrador para el DPD). Solo falta citar PD-01, PD-07 y PD-08 en lugar de las tareas de `PLAN_EVOLUCION_FIRMA`.

Nota: este apartado no sustituye el asesoramiento jurídico; la EIPD y la base jurídica las valida el DPD del hospital.

## Objetivos no funcionales

Son objetivos propuestos para un hospital mediano (un servidor, hasta 150 tablets). Deben confirmarse con el primer cliente. Línea base medida el 2026-11-28 en `docs/rendimiento-base.md` (VM de 4 vCPU, antes de PD-02, TSA simulada; hay que repetirla con PostgreSQL): PDF → tablet p95 0,55 s; firma → sellado p95 1,35 s a 30 firmas por minuto; 150 tablets por WebSocket sin caídas. Faltan la carga de 1 h, RPO, RTO, disponibilidad, el límite de 20 MB y el modo offline. Las pruebas de carga (T-00.9 y T-09.6) los convierten en umbrales que hacen fallar la CI nocturna.

| Métrica | Objetivo | Cómo se mide |
| --- | --- | --- |
| PDF impreso → visible en la tablet | p95 ≤ 3 s | k6 + marca de tiempo en auditoría |
| Firma enviada → PDF sellado con TSA | p95 ≤ 5 s, p99 ≤ 10 s | k6 contra TSA simulada con 300 ms de latencia |
| Tablets conectadas por servidor | 150 simultáneas | k6 WebSocket |
| Carga sostenida | 30 documentos por minuto durante 1 h sin errores | k6 |
| Tamaño máximo de PDF | 20 MB y 100 páginas | Test de límite en backend y motor |
| Pérdida máxima de datos (RPO) | ≤ 15 min | Archivado WAL + prueba de restauración |
| Tiempo de recuperación (RTO) | ≤ 4 h con un servidor; ≤ 15 min con HA | Simulacro documentado |
| Disponibilidad en horario asistencial | 99,5 % (99,9 % con HA en fase 3) | Métricas Prometheus |
| Firma sin conexión | Hasta 8 h y 20 documentos por tablet | E2E con red cortada |
| Vulnerabilidades | 0 críticas o altas con arreglo disponible | Trivy y npm audit / pip-audit en CI |

**T-09.6 Pruebas de carga continuas**. Orden: «Convierte los escenarios de e2e-tests/load/ en un job nocturno con los umbrales de esta tabla como `thresholds` de k6. Publica el informe como artefacto y compara con docs/rendimiento-base.md; abre un issue si alguna métrica empeora más de un 10 %.»
- **Estado (2026-11-29): Pendiente.** `e2e-tests/load/run.sh` ya admite `LOAD_ENFORCE_THRESHOLDS=1`; falta el job nocturno, el artefacto y la comparación.

## Criterios de salida

### De cada fase

Una fase no empieza hasta que se cumplen todos los criterios de la anterior. Los marcados (H) los confirma una persona.

| Fase | Criterios para cerrarla |
| --- | --- |
| −1 Preparación | T-00.2 a T-00.9 hechas; ADR-0001 (sobre biométrico), ADR-0002 (TSA) y ADR-0003 (certificado de sello) aceptados (H). Cumplido salvo los flecos de T-00.4, T-00.6 y T-00.9 |
| 0 Legal y custodia | Ningún código del servidor carga una clave privada biométrica (test en CI); todo PDF sale B-LT y valida con pyHanko; ceremonia de claves H-01 hecha con acta (H); revisión de seguridad sin hallazgos altos abiertos |
| 1 Plataforma segura | Suite completa contra PostgreSQL; test de fuga entre tenants con 0 fallos; restauración de copia probada; agentes con mTLS en preproducción; ningún certificado autofirmado; rendimiento no peor que la línea base en más de un 10 % |
| 2 Producto clínico | E2E de identificación y confirmación del paciente; E2E de conflicto offline; el verificador de auditoría detecta alteración, borrado y recadenado; auditoría externa sin hallazgos críticos o altos abiertos (H) |
| 3 Escala y cierre | Objetivos no funcionales cumplidos en la prueba de carga; matriz ENS revisada por consultor (H); EIPD validada por el DPD (H); simulacro de recuperación dentro del RTO |

### De las tareas documentales

Estas tareas no se pueden comprobar con tests, así que su aceptación se concreta aquí:

- **T-01.4 Ceremonia de claves:** lista de pasos numerados ejecutable sin conocimientos previos, roles (custodios, testigo), materiales, plantilla de acta con campos para firma y destino de cada participación.
- **T-04.0 Preguntas para el HIS:** preguntas cerradas sobre producto y versión del HIS, interfaces disponibles, identificador de paciente, entorno de pruebas, formato de retorno y contactos técnicos.
- **T-05.4d Guía GPO/Intune (escrita en `docs/GUIA_DESPLIEGUE_AGENTE.md`):** comandos `msiexec` exactos con sus propiedades, cómo comprobar la instalación, cómo desinstalar y cómo actualizar.
- **T-06.4 Guía MDM:** pasos para iPadOS y Android Enterprise (raíz de confianza, modo quiosco, borrado remoto) y una lista de verificación que una persona ejecuta en una tablet de cada sistema (H).
- **T-09.4 Observabilidad:** panel de Grafana con documentos por estado, latencia de sellado, errores de TSA, cola outbox, tablets conectadas y uso de disco; alertas para TSA caída más de 5 min, outbox con más de 100 pendientes, errores de sellado por encima del 1 %, disco al 80 % y certificados a menos de 30 días.
- **T-10.4 Matriz ENS:** el 100 % de las medidas aplicables a categoría MEDIA tienen responsable y evidencia (ruta del código, configuración o documento); ninguna celda vacía.
- **T-10.5 EIPD:** todas las secciones de la guía de la AEPD; cada riesgo con probabilidad, impacto, medida y riesgo residual.

## Anexo A: máquina de estados del documento

Todo documento sigue esta máquina de estados y solo cambia de estado mediante `documentState.transition()` (T-00.6). Cualquier estado nuevo exige un ADR. Cada transición genera un evento de auditoría.

La tabla siguiente es la especificación completa de la máquina de estados (el documento original incluye además un diagrama).

| Desde | Evento | Hacia | Quién lo provoca |
| --- | --- | --- | --- |
| — | PDF subido por agente o API | `RECIBIDO` | agente, integración |
| `RECIBIDO` | paciente identificado | `LISTO_PARA_FIRMA` | sistema |
| `RECIBIDO` | no se puede identificar al paciente | `PENDIENTE_IDENTIFICACION` | sistema |
| `PENDIENTE_IDENTIFICACION` | identificación manual o reintento correcto | `LISTO_PARA_FIRMA` | IT, sistema |
| `LISTO_PARA_FIRMA` | abierto en tablet y paciente confirmado | `EN_FIRMA` | profesional |
| `EN_FIRMA` | cerrado sin firmar | `LISTO_PARA_FIRMA` | profesional |
| `EN_FIRMA` | firma recibida con versión y hash correctos | `FIRMADO` | dispositivo |
| `EN_FIRMA` | firma offline sobre versión cambiada o documento anulado | `CONFLICTO` | sistema |
| `EN_FIRMA` | el paciente rechaza firmar | `RECHAZADO` | profesional |
| `CONFLICTO` | documento reemitido | `LISTO_PARA_FIRMA` (versión nueva) | profesional, IT |
| `RECIBIDO`, `PENDIENTE_IDENTIFICACION`, `LISTO_PARA_FIRMA`, `EN_FIRMA` | anulación | `ANULADO` | IT (ADR-0009, D11: el profesional no anula; la integración por la API v1, solo si nadie lo tiene abierto) |
| `FIRMADO` | envío al motor | `SELLANDO` | sistema |
| `SELLANDO` | PDF sellado y validado como B-LT | `SELLADO` | sistema |
| `SELLANDO` | TSA no disponible | `PENDIENTE_SELLO_TIEMPO` | sistema |
| `PENDIENTE_SELLO_TIEMPO` | reintento correcto | `SELLADO` | sistema |
| `SELLANDO` | fallo de firma o de validación | `ERROR_SELLADO` | sistema |
| `ERROR_SELLADO` | reintento autorizado | `SELLANDO` | IT |
| `SELLADO` | entrega confirmada por todos los conectores | `ENTREGADO` | sistema |
| `SELLADO`, `ENTREGADO` | vence la retención sin bloqueo legal | `PURGADO` | sistema |

Estados finales: `ANULADO`, `RECHAZADO` y `PURGADO`. La ampliación a B-LTA (T-03.3) no cambia el estado: crea una versión nueva del PDF.

### Estado real en el backend (T-00.6, 2026-11-28)

La máquina de estados vive en `backend/src/domain/documentState.ts`: estados, eventos, actores, tabla de transiciones con el evento de auditoría de cada una, `transition()` (con la condición atómica sobre el estado de origen y la auditoría en la misma transacción de la cadena de hash) y `createDocument()` para el estado inicial. Es el único código que escribe `Document.status`; lo vigila `backend/src/__tests__/plan/t00-6-document-state.test.ts`, que además recorre la matriz completa de estados × eventos × actores. Las diferencias entre el código y la tabla de arriba las decidió el usuario en el issue #11 y están en el [ADR-0009](adr/0009-maquina-de-estados-estado-real.md) (`aceptada`, 2026-11-28). Inventario y detalle en `docs/historial-tareas/T-00.6.md`.

**Esquema.** `Document.status` es un enum de PostgreSQL (`DocumentStatus`, migración 0003, T-00.6) con los valores de `DOCUMENT_STATUS`; la BD rechaza cualquier otro. Las transiciones se siguen validando en el dominio: un objeto con un estado fuera del enum se rechaza sin tocar la fila.

| Código (valor en BD y API) | Anexo A | Diferencia (ADR-0009) |
| --- | --- | --- |
| `PENDING` | `RECIBIDO`, `PENDIENTE_IDENTIFICACION`, `LISTO_PARA_FIRMA` | No se distinguen hasta T-04.1: un documento sin plantilla también está `PENDING` |
| `PROCESSING` | `EN_FIRMA` | — |
| `COMPLETED` | `FIRMADO`, `SELLANDO`, `SELLADO` y también `RECHAZADO` | Firma y sellado son síncronos; sin TSA se sella sin sello de tiempo (`TSA_UNAVAILABLE`), no hay `PENDIENTE_SELLO_TIEMPO`. Decidido (D8): la negativa del paciente (B4) queda `COMPLETED` con `consentDecision = 'REJECTED'` y se sella; no hay `RECHAZADO` |
| `CANCELLED` | `ANULADO` | Decidido (D11): solo anula IT (panel) y la integración (API v1, solo si está `PENDING`, D4); el profesional no |
| `MARKING_FOR_DELETION`, `EXPIRED` | — | Aceptado (D5): caducidad B6 de los no firmados, en dos pasos auditados (`DOCUMENT_EXPIRING`, `DOCUMENT_EXPIRED`) |
| (marca `filename = '[PURGED].pdf'`) | `PURGADO` | Aceptado, pendiente del DPD (D10): la purga RGPD no cambia el estado y purga también documentos no firmados |

**Transiciones del código que la tabla de arriba no recoge, aceptadas por el ADR-0009:** liberación de un bloqueo abandonado por el sistema (D1, L5) y del bloqueo de otro por IT (D2); cancelación por la integración (D4); creación del documento de revocación (B5) por un profesional o IT (D6); subida desde el panel (D7); firma con la sesión del profesional y el token de la tablet (D9).

**Aplicado el 2026-11-29: IT no reclama documentos para firma (D3).** Solo doctor y nurse; IT conserva liberar y cancelar. IT abre los pendientes en una vista previa de solo lectura de la tablet, que no los bloquea (`DocumentPreview`).

**Auditoría de las subidas (ADR-0009).** Registra el operador real: `INGESTA-LOCAL` para el agente del PC clínico (marca `req.isLocalAgent` que pone `allowLocalhostOrAuth`), el `operatorId` del token para el panel y `API:<clave>` para la API v1. `INGESTA-LOCAL`, los identificadores que empiezan por `SYSTEM` y los que empiezan por `SUPERADMIN:` están reservados: el alta de profesionales los rechaza. **Carrera en la cancelación por la API v1:** si la ruta vio `PENDING` y una tablet lo reclamó antes de escribir, la respuesta es 409.

**Sellado (ADR-0010, fase 0):** `PENDIENTE_SELLO_TIEMPO` es `PENDING_TIMESTAMP` y `ERROR_SELLADO` es `SEAL_ERROR`. Eventos: `SEAL_PENDING` (PROCESSING → PENDING_TIMESTAMP, profesional), `SEAL_COMPLETED` (PENDING_TIMESTAMP → COMPLETED, sistema), `SEAL_FAILED` (PROCESSING o PENDING_TIMESTAMP → SEAL_ERROR) y `SEAL_RETRY` (SEAL_ERROR → PENDING_TIMESTAMP, IT). `SELLANDO` no existe: el sellado es síncrono.

Estados de la tabla de arriba que aún no existen y su tarea: `RECIBIDO`/`PENDIENTE_IDENTIFICACION` (T-04.1), `CONFLICTO` (T-07.3a), `ENTREGADO` (T-04.5).

## Anexo B: contratos de datos y API

Estos contratos son vinculantes: no se cambian sin un ADR. T-00.8 los convierte en archivos de `docs/contracts/` validados en CI.

### Sobre biométrico v2

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "biometric-envelope-v2",
  "type": "object",
  "required": ["v", "keyId", "alg", "wrappedKey", "iv", "aad", "ciphertext"],
  "additionalProperties": false,
  "properties": {
    "v": { "const": 2 },
    "keyId": { "type": "string", "pattern": "^bio-[0-9]{4}-[0-9]{2}$" },
    "alg": { "enum": ["RSA-OAEP-256+A256GCM", "HPKE-X25519+A256GCM"] },
    "wrappedKey": { "type": "string", "contentEncoding": "base64url" },
    "iv": { "type": "string", "contentEncoding": "base64url" },
    "aad": {
      "type": "object",
      "required": ["documentId", "documentVersion", "pdfSha256"],
      "properties": {
        "documentId": { "type": "string", "format": "uuid" },
        "documentVersion": { "type": "integer", "minimum": 1 },
        "pdfSha256": { "type": "string", "pattern": "^[a-f0-9]{64}$" }
      }
    },
    "ciphertext": { "type": "string", "contentEncoding": "base64url" }
  }
}
```

El AAD real del cifrado GCM es la serialización JSON canónica (RFC 8785) del objeto `aad` más el `keyId`.

### Evento de auditoría

Campos obligatorios: `seq` (entero creciente), `id` (uuid), `tenantId`, `at` (ISO 8601 UTC, hora del servidor), `actor` (`{type: user|agent|device|system, id}`), `action` (catálogo cerrado en código), `resource` (`{type, id}`), `documentSha256` si aplica, `ip`, `prevHash`, `hash` (SHA-256 de la serialización canónica sin `hash`). Prohibido incluir nombre de paciente, contenido clínico o datos biométricos.

### Mensaje outbox

`{id, tenantId, documentId, documentVersion, connector, idempotencyKey, attempts, nextAttemptAt, lastError, status: pending|sent|dead}`; `idempotencyKey` = `documentId:documentVersion:connector`.

### Endpoints nuevos

| Método y ruta | Autenticación | Tarea |
| --- | --- | --- |
| `POST /api/v1/integrations/documents` | OAuth2 client credentials o mTLS por tenant | T-04.3 |
| `POST /api/v1/agents/enrollment-codes` | JWT rol IT | T-05.1 |
| `POST /api/v1/agents/enroll` | Código de un solo uso | T-05.1 |
| `POST /api/v1/agents/upload` | mTLS de agente | T-05.2b |
| `GET /api/v1/agents/manifest` | mTLS de agente | T-05.5a |
| `GET /api/time` | Ninguna | T-07.4 |
| `GET /api/v1/patients/{mrn}/documents` | JWT rol IT | T-10.3 |
| `POST /setup` | Token de primer arranque | T-09.1a |
| `POST /pdf/extend-lta` (motor, red interna) | X-Engine-Key | T-03.3a |
| `POST /tsa/timestamp` (motor, red interna) | X-Engine-Key | T-08.3a |

### Errores

Todas las respuestas de error siguen RFC 9457 (`application/problem+json`) con un `type` estable, por ejemplo `/errors/document-conflict` (409), `/errors/tenant-forbidden` (403), `/errors/tsa-unavailable` (503), `/errors/envelope-aad-mismatch` (422), `/errors/agent-revoked` (401).

## Anexo C: catálogo de configuración

Toda variable nueva se añade a esta tabla y al esquema de validación (T-00.7a y T-00.7b). Los valores secretos se leen siempre de un archivo de Docker secret (`*_FILE`), nunca de una variable en claro en producción. La configuración por departamento (retención, límites offline, conectores) vive en la base de datos, no en variables.

| Variable | Servicio | Producción | Desarrollo | Para qué |
| --- | --- | --- | --- | --- |
| `DB_PASSWORD_FILE`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER` | backend y db-migrate (entrypoint) | Obligatoria la contraseña. Backend: `DB_USER=clinicsign_app` con el secreto `db_app_password`; db-migrate: `DB_USER=app_migrator` con `db_password` (ADR-0011). Resto con defecto `db`, `5432`, `clinicsign` | `DATABASE_URL` directa | Conexión PostgreSQL; `docker-entrypoint.sh` compone `DATABASE_URL` (PD-02). Sustituye a `DATABASE_URL_FILE` |
| `DB_APP_PASSWORD_FILE` | db-migrate | Obligatoria (secreto `db_app_password`, hexadecimal) | — | Contraseña que `db-migrate.sh` fija al rol `clinicsign_app` |
| `PG_VOLUME_PATH` | db | `./volumes/pg` (UID 70) | `./volumes/pg` | Datos de PostgreSQL |
| `PGBACKREST_REPO_PATH` | db | Otro disco o la NAS (UID 70, `750`) | `./volumes/pgbackrest` | Repositorio de pgBackRest: copias físicas y WAL archivado, cifrados (T-02.5b) |
| `PGBACKREST_RETENTION_FULL` | db (`PGBACKREST_REPO1_RETENTION_FULL`) | `2` | `2` | Copias completas de pgBackRest que se conservan; fija la ventana de PITR (T-02.5b) |
| secreto `pgbackrest_cipher_pass` | db | Obligatorio (lo crean `setup-install.sh` y `migrate-secrets.sh`; UID 70, `600`) | Aleatorio | Contraseña de cifrado del repositorio de pgBackRest; la lee `/usr/local/bin/pgbackrest`, nunca una variable (T-02.5b) |
| `PGBACKREST_FULL_DAY` | `scripts/backup.sh` | `7` (domingo) | `7` | Día de la semana (1–7) de la copia física completa; el resto, diferencial (T-02.5b) |
| `PITR_TIMEOUT` | `scripts/restore-test.sh --pitr` | `1800` | `1800` | Segundos máximos de la restauración de prueba (T-02.5b) |
| `TEST_DATABASE_URL` | tests del backend | — | `postgresql://postgres:test@127.0.0.1:55432/postgres` | Servidor PostgreSQL de jest (T-02.2) |
| `JWT_SECRET_FILE`, `SUPERADMIN_JWT_SECRET_FILE` | backend | Obligatorias | Aleatorias | Firma de sesiones |
| `CRYPTO_SECRET_FILE` | backend | Obligatoria | Aleatoria | Cifrado de datos en reposo del backend |
| `ENGINE_API_KEY_FILE` | backend, motor | Obligatoria, ≥ 32 caracteres | Clave de desarrollo | Autenticación interna backend → motor |
| `PYTHON_ENGINE_URL` | backend | Obligatoria | `http://localhost:8000` | URL interna del motor |
| `PUBLIC_BASE_URL` | backend | Obligatoria | `https://localhost` | URL que usan agentes y tablets |
| `BIOMETRIC_PUBLIC_KEYS_FILE` | backend | Obligatoria | Claves de test | Historial de claves públicas biométricas (PD-01) |
| `PADES_LEVEL` | motor | `B-LT` (por defecto) | `B-T` | Nivel de firma al sellar: B-T, B-LT o B-LTA (PD-03) |
| `TSA_REQUIRED` | backend, motor | `true` | `false` | Bloquea la entrega sin sello de tiempo |
| `TSA_URLS` | motor | Obligatoria con `ENABLE_TSA=true`, ≥ 2 | TSA de test | TSA principal y de respaldo, en orden (existe desde la fase 0; `TSA_URL` se acepta como una sola). ADR-0017: alternativa a la pantalla «Sello de tiempo» de SuperAdmin, que manda si tiene alguna TSA |
| Pantalla «Sello de tiempo» (no es una variable) | backend → motor | Dos TSA cualificadas con su autenticación y las raíces confirmadas | TSA de test | ADR-0017 (T-03.7): TSA de la instalación en `InstallationSetting` (clave `tsa`, solo SuperAdmin), con usuario y contraseña, token en cabecera o certificado de cliente cifrados con `CRYPTO_SECRET`. El backend la envía al motor en cada sellado (`tsa_config`); caché de 30 s. Sin TSA en la pantalla ni en el motor, se sella sin sello de tiempo y se añade uno posterior al configurarla |
| `ENGINE_DEV_CERT` | motor | Debe ser `false`; el motor no arranca con `true` si `NODE_ENV`/`APP_ENV` es producción | `true` | Certificado autofirmado de pruebas |
| `TLS_CERT_FILE`, `TLS_KEY_FILE`, `TLS_CHAIN_FILE` | proxy | Obligatorias | Certificado de la PKI de test | TLS del servidor (PD-06) |
| `AGENT_KEY_LEGACY_UNTIL` | backend | No | vacía | Fecha `AAAA-MM-DD` hasta la que vale la `AGENT_KEY` por departamento; después solo el certificado de cliente (T-05.2b) |
| `AGENT_CA_KEY_FILE`, `AGENT_CA_CERT_FILE` | backend | Para registrar agentes (sin ellas `/enroll` responde 503) | PKI de test (`tests/pki`, solo en tests) | Rutas de la clave (Docker secret) y del certificado de la CA que firma los certificados de agentes (T-05.1) |
| `FIRST_RUN_TOKEN_FILE` | backend | No (sin ella `/setup` responde 404) | — | Ruta del token de un solo uso de la configuración inicial `/setup` (Docker secret `first_run_token`, lo crea `setup-install.sh`; vale 1 h desde que se escribe) (T-09.1) |
| `TLS_CERT_FILE` | backend | No (sin ella no hay estado del TLS ni avisos) | — | Ruta del certificado TLS del servidor con su cadena (Docker secret `tls_cert`, lo crea o copia `setup-install.sh`); el backend solo lee el certificado público (T-06.1, T-06.5) |
| `OFFLINE_QUEUE_KEY_FILE` | backend | No (sin ella la firma sin conexión no está disponible: 503) | — | Clave privada RSA de la cola de firmas sin conexión (Docker secret `offline_queue_key`, lo crea `setup-install.sh`; nunca se regenera) (ADR-0016) |
| `OFFLINE_SIGNATURE_MAX_HOURS` | backend | No | 12 | Horas máximas entre el inicio de sesión con que se firmó sin conexión y la llegada de la firma al servidor (ADR-0016) |
| `AGENT_KEY_LEGACY_UNTIL` | backend | Fecha o vacío | Vacío | Fin del periodo de transición desde AGENT\_KEY |
| `REDIS_URL` | backend | Solo con HA (`redis://redis:6379`; perfil `ha` de compose) | Vacío | Varias instancias: adaptador de Socket.io, límites de peticiones compartidos y cerrojo por trabajo (T-02.6); puede llevar contraseña, no se muestra en los errores |
| `AUDIT_ANCHOR_SYSLOG` | backend | Recomendada | Vacío | Destino syslog TLS de las anclas (PD-08) |
| `AUDIT_ANCHOR_S3_ENDPOINT`, `AUDIT_ANCHOR_S3_BUCKET`, `AUDIT_ANCHOR_S3_CREDENTIALS_FILE` | backend | Opcional | Vacío | Copia con Object Lock |
| `SMTP_URL_FILE` | backend | Recomendada | Vacío | Alertas por correo a IT |
| `NTP_SERVERS` | backend | Recomendada: los NTP del hospital (`host[:puerto]`, coma, máx. 5) | Vacío | Servidores con los que el backend mide la deriva de su reloj (T-03.6). Vacío = no configurada |
| `NTP_MAX_DRIFT_MS` | backend | `1000` | `1000` | Deriva máxima tolerada antes de degradar `/api/health` (aviso, no caída) |
| `LOG_LEVEL` | todos | `info` | `debug` | Nivel de log |
| `METRICS_ENABLED` | backend, motor | `true` | `false` | Endpoint `/metrics` en red interna |
| `APP_ENV` | todos | `production` | `development` | Activa las comprobaciones estrictas de producción |

### Estado real en el backend (T-00.7a, 2026-11-28)

El backend valida al arrancar con zod (`backend/src/config-schema.ts`; el arranque, en `config.ts`) y lee su configuración solo con `config`. `.env.example` se genera con `npm run gen:env-example`. T-00.7a no cambia ninguna variable ni valor por defecto: lo que sigue son las diferencias entre esta tabla y el código, para que una persona decida cuáles se cierran y en qué tarea.

| Anexo C | Backend hoy |
| --- | --- |
| `DATABASE_URL_FILE` | Sustituida (PD-02, 2026-11-29) por `DB_PASSWORD_FILE` y `DB_*`: el contenedor de PostgreSQL necesita la contraseña sola (`POSTGRES_PASSWORD_FILE`) y así no se duplica en dos secretos. Lo leen el entrypoint y Prisma, no `config-schema.ts`. **Pendiente de confirmar por una persona.** |
| `JWT_SECRET_FILE`, `SUPERADMIN_JWT_SECRET_FILE` | Existen y son obligatorias también en desarrollo. Si coexisten variable y archivo, manda la variable (también en producción). |
| `CRYPTO_SECRET_FILE` | Existe, pero no se exige al arrancar (falla al cifrar). |
| `ENGINE_API_KEY_FILE` (≥ 32) | Existe y es obligatoria en producción; la longitud mínima no se comprueba en el backend. |
| `PYTHON_ENGINE_URL`, `PUBLIC_BASE_URL` | Existen pero son opcionales (defecto `http://localhost:8000`; sin `PUBLIC_BASE_URL` el instalador del agente responde 503 en producción). |
| `LOG_LEVEL` | Existe; defecto `info` (también en desarrollo). |
| `APP_ENV` | No existe: el backend usa `NODE_ENV`; el motor, `ENVIRONMENT`. |
| `TSA_REQUIRED` | No existe: se mantiene `TSA_POLICY=strict\|fallback`, con `strict` por defecto en docker-compose (fase 0). ADR-0017: sin ninguna TSA configurada se admite sellar sin sello de tiempo (con aviso y sello posterior); con TSA configurada y caída, `strict` deja el documento pendiente de sello. |
| `PADES_LEVEL` | Solo la lee el motor; `B-T`, `B-LT` (por defecto desde la fase 0) o `B-LTA`. |
| `NTP_SERVERS`, `NTP_MAX_DRIFT_MS` | Existen desde T-03.6 (2026-11-29) con el significado de la tabla; validadas en `config-schema.ts`, en `.env.example` y en `docker-compose.yml`. El motor no las lee: comparte el reloj del host. |
| `BIOMETRIC_PUBLIC_KEYS_FILE` (descartada: las claves públicas siguen en la BD), `SIGNER_BACKEND`, `PKCS11_*`, `TLS_*_FILE`, `REDIS_URL`, `AUDIT_ANCHOR_*`, `SMTP_URL_FILE`, `METRICS_ENABLED` | No existen todavía. |

Variables que el backend ya lee y esta tabla no recoge (a añadir cuando se decida): `PORT`, `NODE_ENV`, `IS_DOCKER`, `TRUST_PROXY`, `ALLOWED_ORIGINS`, `VERIFY_BASE_URL`, los límites `*_RATE_LIMIT_*`, `WEBHOOK_ALLOWED_HOSTS`, `WEBHOOK_ALLOW_HTTP`, `SIEM_*`, `CUPS_SERVER`, `RETENTION_YEARS`, `DISPLAY_TIMEZONE`, `LOCK_TIMEOUT_MINUTES`, `UPLOAD_DUPLICATE_WINDOW_MINUTES` (T-05.3b: minutos en que el mismo PDF del mismo agente con `Idempotency-Key` se rechaza con 409; 60 por defecto), `DEVICE_TOKEN_TTL`, `PDF_TEXT_*`, `PADES_RENEW_BEFORE_DAYS`, `ADMIN_2FA_REQUIRED`, `BIOMETRIC_SERVER_KEY`, `BIOMETRIC_KEY_GRACE_HOURS`, `BIOMETRIC_KEYS_DIR`, `LICENSE_*`, `AGENT_DOWNLOADS_DIR` y las credenciales iniciales. Todas están declaradas en el esquema.

## Decisiones y riesgos

Las decisiones las toma el responsable del producto. Todas las que estaban abiertas se tomaron el 2026-11-29.

### Decisiones registradas (ADR)

| ADR | Decisión | Estado | Bloquea |
| --- | --- | --- | --- |
| 0001 | Sobre biométrico: RSA-OAEP-SHA256 de 4096 bits con campo `alg` para migrar a HPKE; se mantiene el sobre v2 actual | aceptada | T-01.2 |
| 0002 | TSA cualificada: dos prestadores (principal y respaldo, `TSA_URLS`); sin TSA no se entrega; DigiCert solo para pruebas | aceptada (punto 2 modificado por el ADR-0017: sin ninguna TSA configurada se sella con aviso y sello posterior) | T-03.2 |
| 0003 | Certificado de sello: `.p12` cifrado; sin PKCS#11/HSM (modificada el 2026-11-29) | aceptada | T-03.5 (descartada) |
| 0004 | CA del TLS: AD CS del hospital si existe; si no, step-ca propia con ACME | aceptada | T-06.2 |
| 0005 | Agente Windows: se sigue con Node (ejecutable único, servicio con WinSW y MSI); sin reescritura | aceptada | T-05.4 |
| 0007 | Alta disponibilidad: un servidor con RTO de 4 h en el piloto; HA después | aceptada | T-02.6 |
| 0008 | PyMuPDF (AGPL-3.0): sustituido por reportlab y pypdf (pypdfium2 solo en tests), sin dependencias comerciales | aceptada y aplicada (2026-11-29) | — |
| 0009 | Máquina de estados: modela el comportamiento real (decisiones del issue #11) | aceptada | T-00.6 |
| 0010 | Estados `PENDIENTE_SELLO_TIEMPO` y `ERROR_SELLADO` con sus transiciones | aceptada | T-03.2, T-03.4 |
| 0012 | Archivado continuo de WAL con pgBackRest (frente a WAL-G); riesgo de mantenimiento aceptado con revisión anual (aviso de abandono de abril de 2026, retirado en mayo) | aceptada (2026-11-29) | T-02.5b |
| 0017 | TSA configurable desde la pantalla de SuperAdmin (credenciales básica, certificado de cliente o token; raíces confirmadas con «Probar conexión»); se permite sellar sin TSA configurada, con aviso y sello posterior (modifica el punto 2 del ADR-0002) | aceptada (2026-11-30) | T-03.7 |

### Decisiones que destapó el análisis del código (tomadas el 2026-11-29)

| Asunto | Decisión | Afecta a |
| --- | --- | --- |
| Estados nuevos de sellado | ADR nuevo: ADR-0010 | T-03.2, T-03.4 |
| Origen de las claves públicas biométricas | La BD por departamento, como hoy (no un Docker secret) | T-01.1 |
| Shamir implementado a mano en la herramienta de custodia | Sustituirlo por una librería auditada | T-01.4 |
| Modo standalone (ejecutable sin Docker) | Se retira al pasar a PostgreSQL (hecho el 2026-11-29) | T-02.1 |
| API de entrada del HIS | Se mantiene `/api/v1/documents` con clave Bearer y se amplía con episodio y tipo documental | T-04.3 |
| Confirmación del paciente en la tablet | Activable o desactivable desde el panel de IT, nunca fija en el código | T-04.4 |
| Firmas offline pendientes al cerrar sesión | Se conservan cifradas con una clave del dispositivo y se envían al volver la red | T-07.1 |
| Alcance del modo offline | Solo encolar firmas; no se descargan documentos | T-07.2 |
| Significado de «purgar» | Anonimizar conservando la cadena, como hoy | T-10.1 |
| Raíces Merkle de la auditoría | Una por departamento | T-08.2 |

### Riesgos principales

- **Firmas antiguas sin AAD ni B-LT**: los documentos ya firmados no se pueden mejorar retroactivamente. Mitigación: ampliar a B-LTA lo antes posible lo que haya, mientras los certificados sigan vigentes, y documentar el nivel de cada documento.
- **Dependencia del MDM del hospital (PD-06, PD-07)**: si el hospital no gestiona sus tablets, la confianza TLS y el borrado remoto quedan débiles. Mitigación: exigir MDM como requisito de despliegue.
- **Código de seguridad que compila pero es incorrecto**: Mitigación: revisión humana obligatoria en PD-01, PD-02 (RLS), PD-03 y PD-05, y una auditoría externa de seguridad al cerrar la fase 2.
- **CI sin ejecutar**: sin créditos de GitHub Actions la CI no protege `main`. Mitigación: comprobar la definición de hecho en local y recuperar la CI (créditos o runner propio) antes de la fase 1.

## Tabla de tareas

Las órdenes completas están en las secciones de cada PD; esta tabla resume dependencias y estado.

- **Depende de:** tareas que deben estar hechas antes de empezar.
- **Tamaño:** S pequeña, M mediana, L grande.
- **Esquema:** Sí = crea una migración de base de datos. Una PR puede llevar varias migraciones del mismo bloque de trabajo.
- **Revisión:** CI = basta con la CI; SR = además revisión de seguridad; H = además revisión humana antes de fusionar.
- **Estado:** comprobado en el código el 2026-11-29. *Aplazada* = fuera de las fases actuales por decisión («Decisión sobre el HIS», en «Alcance del piloto»).

| ID | Tarea | Depende de | Tamaño | Esquema | Revisión | Fase | Estado |
| --- | --- | --- | --- | --- | --- | --- | --- |
| T-00.2 | Registro de decisiones (ADR) | — | S | No | H | −1 | Hecha |
| T-00.3 | PKI de prueba compartida | — | M | No | SR | −1 | Hecha |
| T-00.4 | CI base | — | S | No | CI | −1 | Parcial |
| T-00.5 | Auditoría de licencias | — | S | No | H | −1 | Hecha |
| T-00.6 | Máquina de estados del documento | — | M | Sí | SR | −1 | Hecha |
| T-00.7a | Configuración validada del backend | — | S | No | CI | −1 | Hecha |
| T-00.7b | Configuración validada del motor | — | S | No | CI | −1 | Hecha |
| T-00.8 | Contratos (JSON Schema, OpenAPI) | — | S | No | CI | −1 | Hecha |
| T-00.9 | Línea base de rendimiento | T-00.4 | M | No | CI | −1 | Parcial |
| T-01.0 | Reconocimiento custodia biométrica | — | S | No | CI | 0 | Hecha |
| T-01.1 | Eliminar la clave privada del servidor | T-01.0, T-00.7a | S | No | SR + H | 0 | Hecha |
| T-01.2a | Sobre v2 en la tablet (WebCrypto) | T-01.0, T-00.8, ADR-0001 | M | No | SR + H | 0 | Hecha |
| T-01.2b | Validación del sobre v2 en backend | T-01.2a | S | No | SR | 0 | Hecha |
| T-01.3 | Incrustar el sobre bajo el sello | T-01.2b, T-00.3 | M | No | SR | 0 | Hecha |
| T-01.4 | Herramienta y guía de ceremonia de claves | T-01.0 | M | No | SR + H | 0 | Hecha |
| T-01.5 | Copias y documentación PD-01 | T-01.1, T-01.4 | S | No | CI | 0 | Hecha |
| T-03.0 | Reconocimiento PAdES y TSA | — | S | No | CI | 0 | Hecha |
| T-03.1 | Sellado PAdES-B-LT | T-03.0, T-00.3, T-00.7b | M | No | SR | 0 | Hecha |
| T-03.2a | Señal de TSA no disponible en el motor | T-03.1 | S | No | CI | 0 | Hecha |
| T-03.2b | Estado pendiente de sello y reintentos | T-03.2a, T-00.6 | M | Sí | SR | 0 | Hecha |
| T-03.2c | Aviso de sello pendiente en la tablet | T-03.2b | S | No | CI | 0 | Hecha |
| T-03.3a | Endpoint de ampliación LTA | T-03.1 | M | No | SR | 0 | Hecha |
| T-03.3b | Trabajo diario de ampliación LTA | T-03.3a | M | Sí | SR | 0 | Hecha |
| T-03.4 | Autovalidación tras sellar | T-03.1 | S | No | SR | 0 | Hecha |
| T-03.5 | Firma con HSM o PKCS#11 | T-03.1, ADR-0003 | M | No | SR + H | 0 | Descartada |
| T-03.6 | Control de reloj NTP | T-00.4 | S | No | CI | 0 | Hecha |
| T-03.7a | Motor: autenticación ante la TSA, raíces por petición y prueba de conexión | ADR-0017 | M | No | SR | 0 | Hecha |
| T-03.7b | Backend: configuración de TSA de la instalación cifrada y enviada al motor | T-03.7a, ADR-0017 | M | Sí | SR | 0 | Hecha |
| T-03.7c | Pantalla «Sello de tiempo» en SuperAdmin | T-03.7b | M | No | CI | 0 | Hecha |
| T-03.7d | Sellado sin TSA configurada: aviso y sello posterior | T-03.7b | M | Sí | SR | 0 | Hecha |
| T-10.5 | Borrador de EIPD | T-01.0 | M | No | H | 0 | Hecha |
| T-02.0 | Reconocimiento del esquema | — | S | No | CI | 1 | Hecha |
| T-02.1a | Servicio PostgreSQL en compose | T-02.0 | S | No | CI | 1 | Hecha |
| T-02.1b | Esquema y migración base PostgreSQL | T-02.1a | L | Sí | SR | 1 | Hecha |
| T-02.1c | Adaptar consultas a PostgreSQL | T-02.1b | M | No | CI | 1 | Hecha |
| T-02.1d | Campos JSON a jsonb | T-02.1c | M | No | SR | 1 | Hecha |
| T-02.2 | Tests contra PostgreSQL | T-02.1c | M | No | CI | 1 | Hecha |
| T-02.3a | Row-Level Security y roles | T-02.2 | M | Sí | SR + H | 1 | Hecha |
| T-02.3b | Contexto de tenant en el backend | T-02.3a | M | No | SR + H | 1 | Hecha |
| T-02.3c | Test de fuga entre tenants | T-02.3b | M | No | SR | 1 | Hecha |
| T-02.4 | Migración de datos a PostgreSQL | T-02.3a | M | No | SR + H | 1 | Retirada |
| T-02.5 | Copias con pgBackRest y prueba de restauración | T-02.1a | M | No | SR | 1 | Hecha (también T-02.5b) |
| T-05.0 | Reconocimiento del agente Windows | — | S | No | CI | 1 | Hecha |
| T-05.1 | CA de agentes y registro | T-05.0, T-02.3b, T-00.3 | L | Sí | SR + H | 1 | Parcial |
| T-05.2a | mTLS en nginx | T-05.1, T-06.1 | S | No | SR | 1 | Parcial |
| T-05.2b | Identidad por certificado en backend | T-05.2a | M | No | SR | 1 | Parcial |
| T-05.3a | Subida robusta en el agente | T-05.0 | M | No | CI | 1 | Hecha |
| T-05.3b | Rechazo de duplicados | T-05.2b | S | Sí | CI | 1 | Hecha |
| T-05.4a | Ejecutable único y servicio Windows | T-05.3a | M | No | CI | 1 | Parcial |
| T-05.4b | MSI e impresora virtual | T-05.4a | L | No | H | 1 | Parcial |
| T-05.4c | Compilación y firma en runner Windows | T-05.4b, H-07 | S | No | H | 1 | Parcial |
| T-05.4d | Guía de despliegue GPO e Intune | T-05.4b | S | No | H | 1 | Parcial |
| T-05.5a | Manifiesto de actualización firmado | T-05.2b | S | No | SR | 1 | Parcial |
| T-05.5b | Actualizador del agente | T-05.5a, T-05.4a | M | No | SR | 1 | Parcial |
| T-05.6 | Panel de agentes | T-05.1 | M | No | CI | 1 | Hecha |
| T-06.1 | Certificados TLS configurables | T-00.4 | S | No | CI | 1 | Hecha |
| T-06.2 | Perfil ACME con step-ca | T-06.1, ADR-0004 | M | No | SR | 1 | Aplazada |
| T-06.3 | Endurecimiento TLS | T-06.1 | S | No | SR | 1 | Hecha |
| T-06.4 | Guía MDM de tablets | T-06.2 | S | No | H | 1 | Hecha |
| T-06.5 | Alertas de caducidad de certificados | T-06.1, T-00.7a | S | No | CI | 1 | Parcial |
| T-09.1a | Asistente de primer arranque y TOTP (backend) | T-02.3b | M | Sí | SR + H | 1 | Hecha |
| T-09.1b | Pantallas de primer arranque y TOTP | T-09.1a | M | No | SR | 1 | Hecha |
| T-09.2 | Dependencias sin `--legacy-peer-deps` | T-00.4 | M | No | CI | 1 | Hecha |
| T-09.3 | E2E en cada PR y suite nocturna | T-00.4 | M | No | CI | 1 | Hecha |
| T-09.4a | Logs estructurados, correlación y métricas | T-00.7a | M | No | CI | 1 | Aplazada |
| T-09.4b | Stack de observabilidad y alertas | T-09.4a | M | No | CI | 1 | Aplazada |
| T-09.5 | SBOM, escaneo Trivy y firma de imágenes | T-00.4 | S | No | CI | 1 | Aplazada |
| T-04.0 | Plantilla de preguntas para el HIS | — | S | No | H | 2 | Aplazada |
| T-04.1 | Modelo de datos de paciente y episodio | T-02.3a | M | Sí | SR | 2 | Parcial |
| T-04.2a | Estrategias de identificación | T-04.1 | M | No | CI | 2 | Parcial |
| T-04.2b | Lectura QR y DataMatrix | T-04.1 | S | No | CI | 2 | Aplazada |
| T-04.3 | API de entrada para el HIS | T-04.2a | M | No | SR | 2 | Parcial |
| T-04.4 | Confirmación de paciente en la tablet | T-04.1 | M | No | CI | 2 | Parcial |
| T-04.5a | Outbox y trabajador de entrega | T-04.1 | M | Sí | SR | 2 | Aplazada |
| T-04.5b | Conector de carpeta | T-04.5a | S | No | CI | 2 | Aplazada |
| T-04.5c | Conector FHIR | T-04.5a, decisión sobre el HIS | M | No | SR | 2 | Aplazada |
| T-04.5d | Conector HL7 v2 MDM | T-04.5a, decisión sobre el HIS | M | No | SR | 2 | Aplazada |
| T-04.5e | Panel de bandeja de salida | T-04.5a | S | No | CI | 2 | Aplazada |
| T-04.6 | Informe de conciliación | T-04.5b | S | No | CI | 2 | Aplazada |
| T-07.0 | Reconocimiento del modo offline | — | S | No | CI | 2 | Pendiente |
| T-07.1 | Almacén cifrado en la tablet | T-07.0, T-01.2a | L | No | SR + H | 2 | Hecha |
| T-07.2a | Límites offline por departamento | T-02.3b | S | Sí | CI | 2 | Pendiente |
| T-07.2b | Purga y límites en la PWA | T-07.2a, T-07.1 | M | No | CI | 2 | Pendiente |
| T-07.3a | Sincronización con conflictos (backend) | T-00.6, T-02.3b | M | Sí | SR | 2 | Parcial |
| T-07.3b | Conflictos en la PWA | T-07.3a | M | No | CI | 2 | Parcial |
| T-07.4 | Desfase de reloj de la tablet | T-07.3b | S | No | CI | 2 | Pendiente |
| T-07.5a | Registro y revocación de tablets | T-02.3b | M | Sí | SR | 2 | Hecha |
| T-07.5b | Borrado local al revocar | T-07.5a, T-07.1 | S | No | SR | 2 | Hecha |
| T-08.1 | Auditoría de solo anexión | T-02.3a | S | Sí | SR | 2 | Pendiente |
| T-08.2 | Lotes Merkle de auditoría | T-08.1 | M | Sí | SR | 2 | Pendiente |
| T-08.3a | Endpoint de sello de tiempo en el motor | T-03.1 | S | No | CI | 2 | Pendiente |
| T-08.3b | Envío de anclas a syslog y S3 | T-08.2, T-08.3a | M | No | SR | 2 | Parcial |
| T-08.4 | Verificador independiente de auditoría | T-08.2 | M | No | SR | 2 | Pendiente |
| T-08.5 | Exportación de auditoría firmada | T-08.3b | S | No | SR | 2 | Parcial |
| T-09.6 | Pruebas de carga continuas | T-00.9, T-09.3 | M | No | CI | 2 | Pendiente |
| T-02.6 | Escalado horizontal con Redis | T-02.3b | M | No | SR | 3 | Hecha |
| T-10.1 | Retención configurable | T-02.3b | M | Sí | SR + H | 3 | Parcial |
| T-10.2a | Texto informativo y firma sin biometría (backend) | — | S | Sí | CI | 3 | Parcial |
| T-10.2b | Texto informativo y firma sin biometría (tablet) | T-10.2a | S | No | CI | 3 | Parcial |
| T-10.3a | API de derecho de acceso | — | S | No | SR | 3 | Hecha |
| T-10.3b | Búsqueda y exportación en el panel de IT | T-10.3a | S | No | CI | 3 | Hecha |
| T-10.4 | Matriz ENS y guía de configuración segura | Fase 2 cerrada | L | No | H | 3 | Pendiente |

### Tareas humanas

| ID | Tarea | Cuándo | Desbloquea |
| --- | --- | --- | --- |
| H-01 | Ceremonia de claves biométricas con dos custodios y un testigo | Tras T-01.4 | Cierre de fase 0 |
| H-02 | Contratar dos TSA cualificadas y obtener el certificado de sello (.p12) | Ahora | Preproducción de fase 0 |
| H-03 | Decidir los ADR-0004 a 0008 y las decisiones nuevas de la sección «Decisiones y riesgos» | Hecha el 2026-11-29 | Tareas que dependen de cada decisión |
| H-04 | Descubrimiento del HIS con IT del hospital (respuestas a T-04.0) | Aplazada: sin cliente con HIS | Integración con el HIS |
| H-05 | Configurar el MDM, distribuir la CA a las tablets y probar la guía T-06.4 | Tras T-06.4 | Cierre de fase 1 |
| H-06 | Contratar y supervisar la auditoría externa de seguridad | Final de fase 2 | Cierre de fase 2 |
| H-07 | Certificado de firma de código para el MSI y secretos en GitHub | Antes de T-05.4c | T-05.4c |
| H-08 | Validación de la EIPD por el DPD y revisión ENS por un consultor | Fase 3 | Cierre de fase 3 |
| H-09 | Recuperar la CI de GitHub (créditos de Actions o runner propio) | Hecha el 2026-11-29 (plan de pago de Actions; la CI corre en cada PR) | Fusionar con CI en verde |
