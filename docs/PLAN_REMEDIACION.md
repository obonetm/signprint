# ClinicSign — Plan de remediación y robustez

Nov 28, 2026 · @Oriol

> **Sistema de agentes retirado (2026-11-29).** Este plan se diseñó para un equipo de agentes de Claude Code (orquestador y subagentes). Se retiró por decisión de obonetm tras cerrar la fase −1 y empezar la fase 0 (T-01.0, T-03.0 y T-03.6 hechas). Las secciones sobre el orquestador, el backlog y `scripts/agents/` quedan como registro; las órdenes de cada tarea siguen valiendo para quien las ejecute. Los diarios de las tareas hechas están en `docs/historial-tareas/` y las reglas vigentes en AGENTS.md.

> **Estado real del código (2026-11-28).** Este plan se escribió a partir del README. El repositorio ya tiene parte de lo que pide: cada tarea de reconocimiento (T-xx.0) debe partir de esta tabla, comprobarla en el código y ajustar las órdenes de su PD en lugar de rehacer lo que existe. Detalle de cada punto en `AUDITORIA.md`, `docs/FUNCIONALIDADES.md` y `docs/PLAN_EVOLUCION_FIRMA.md`. El producto se llama ClinicSign: los identificadores `clinicsign-*`, `clinicsign_…`, `X-ClinicSign-*` y `CLINICSIGN-BIO-v2` que cita esta tabla llegan a `main` con la PR obonetm/signprint#1 (hasta entonces, `cps-*`).
>
> | Tarea o PD | Qué existe ya | Qué falta o hay que ajustar |
> | --- | --- | --- |
> | T-00.4 CI | `.github/workflows/ci.yml` con jobs por paquete (backend, tablet, motor, custodio, agente, SDK, shellcheck, imágenes Docker) y E2E manual | Postgres de servicio, `e2e-smoke`, protección de rama |
> | T-00.6 Estados | Estados en `DOCUMENT_STATUS` (`backend/src/constants.ts`); desde T-00.6, tabla de transiciones y `transition()` en `backend/src/domain/documentState.ts`, único que escribe el estado (test guardián) | Estados del Anexo A que dependen de otras tareas o de ADR; diferencias con el código decididas en el ADR-0009 (subsección «Estado real» del Anexo A); D3 (IT no reclama) pendiente de aplicar |
> | T-00.7a/b Configuración | Backend validado al arrancar con zod (`backend/src/lib/env-schema.ts`, ya era zod; T-00.7a lo pasa a `backend/src/config-schema.ts` + `config.ts` y centraliza la lectura); motor con `EngineSettings` (`dataclass` en `python-pdf-engine/engine_config.py`, no pydantic) | Decidir si se migra a zod/pydantic o se completa lo existente; Anexo C |
> | T-00.8 Contratos | OpenAPI 3.1 de la API v1 (`backend/src/services/openapi.ts`); vectores dorados compartidos en `shared/contract-vectors.json` | JSON Schema del Anexo B en `docs/contracts/` |
> | PD-01 Custodia | Captura enriquecida y vínculo del vector al documento con AAD `CLINICSIGN-BIO-v2` (tablet y backend); herramienta `tools/biometric-escrow` (Shamir 2 de 3, descifrado con acta); modo custodia con `BIOMETRIC_SERVER_KEY=false` | El backend aún puede generar y guardar la clave privada (`biometric-key.service.ts`); sobre como adjunto bajo el sello, historial de claves públicas firmado |
> | PD-03 Valor legal | `TSA_POLICY=strict\|fallback`; PAdES B-LTA opcional (`PADES_LEVEL`) con renovación programada del sello de archivo; avisos de caducidad del certificado | TSA obligatoria con cola y estado propio, autovalidación tras sellar, PKCS#11, control de reloj |
> | PD-04 HIS | API v1 con claves por departamento (`clinicsign_…`), `externalId` y datos del paciente; webhooks firmados (`X-ClinicSign-*`) con cola persistente y reintentos; SDK TypeScript y .NET; extracción de NHC/DNI del texto del PDF | Confirmación de identidad en la tablet, QR/DataMatrix, conectores FHIR/HL7/carpeta (pendiente del ADR y de H-04) |
> | PD-05 Agente Windows | `AGENT_KEY` por departamento; `install.bat` con SHA-256 del ejecutable; subida robusta (120 s, `Retry-After`, sin duplicar lo ya subido); `AGENT_CA_FILE` | Identidad por equipo con mTLS, servicio y MSI, impresora virtual, actualización firmada |
> | PD-06 TLS | Proxy nginx con HSTS y CSP; certificados autofirmados de `setup-install.sh` | PKI interna, ACME, guía MDM, alertas de caducidad TLS |
> | PD-07 Offline | Cola de firmas en IndexedDB con reenvío también sin Background Sync; los conflictos ya no guardan firmas ni tokens; inventario de dispositivos con bloqueo de tablet perdida | Cifrado de la cola, límites de caché, control de desfase de reloj |
> | PD-08 Auditoría | Cadena de hash por departamento (`chainSeq`, `prevHash`, `hash`) con verificación y exportación CSV desde el panel de IT | Solo anexión en BD, lotes Merkle, ancla externa con TSA, verificador independiente |
> | PD-09 Menores | Cambio obligatorio de las credenciales iniciales; 2FA TOTP para IT y SuperAdmin (obligatorio con `ADMIN_2FA_REQUIRED`); logs JSON con pino y redacción de datos personales; 15 E2E de Playwright | `/setup` con token de un solo uso (hoy las credenciales iniciales salen en el log), `--legacy-peer-deps`, `@smoke`, métricas, SBOM |
> | PD-10 RGPD/ENS | Conservación configurable (`RETENTION_YEARS`, 5 años) con purga diaria; texto informativo antes de firmar, copiado a las evidencias; derecho de acceso por NHC o DNI con exportación ZIP; borrador técnico de EIPD en `docs/EIPD_FIRMA_BIOMETRICA.md` | Retención por tipo documental, firma sin biometría, matriz ENS |

## Resumen y cómo usar este plan

Para pasar de un MVP sólido a un producto hospitalario hay que cerrar 10 puntos débiles en 4 fases, precedidas de una fase −1 de preparación. Las fases 0 y 1 (custodia biométrica, valor legal, PostgreSQL y PKI) son bloqueantes para cualquier despliegue con pacientes reales.

Cada punto débil (PD-01 a PD-10) sigue la misma estructura:

- **Problema**: qué falla hoy y por qué importa.
- **Solución propuesta**: la arquitectura objetivo y por qué es la adecuada frente a las alternativas.
- **Tareas para agentes**: órdenes numeradas (T-xx.y), cada una ejecutable por un agente de IA en una rama propia, con archivos afectados, pasos y criterios de aceptación verificables.
- **Pruebas**: qué tests nuevos deben existir y pasar en CI.

El trabajo lo ejecuta un equipo de subagentes de Claude Code dirigido por un agente orquestador. El orquestador lee el backlog, lanza cada tarea con el subagente especialista en una rama y un worktree propios, guarda el progreso en archivos de estado y reanuda solo tras una interrupción o al agotarse el límite de uso. Las personas solo hacen las tareas H-xx, deciden lo que está en Decisiones pendientes y fusionan los PR marcados con revisión humana.

Este plan parte solo del README del repositorio. Antes de ejecutar, el primer agente de cada PD debe hacer la tarea de **reconocimiento** (T-xx.0) para confirmar el estado real del código y ajustar las rutas de archivo.

## Cómo arrancar (tarea humana H-00)

Una persona tarda unos 30 minutos en dejarlo todo en marcha. Después, los agentes trabajan solos hasta que necesitan una decisión o una tarea humana.

1. **Exportar el plan al repositorio.** Descargue este documento como Markdown y guárdelo como `docs/PLAN_REMEDIACION.md` en una rama `pd-00/bootstrap`. Los agentes no leen este documento: leen esa copia. Si el plan cambia, se vuelve a exportar y se hace commit.
2. **Preparar una máquina siempre encendida.** Una VM o servidor de desarrollo (no un portátil que se suspende) con Docker, Node 22, Python 3.11, `gh` autenticado con permisos de PR, `tmux` y Claude Code actualizado. Sin datos reales de pacientes ni secretos de producción.
3. **Activar la continuación automática.** En Claude Code, `/config` → activar *Continue automatically at usage limit* (en `~/.claude/settings.json` es `"autoContinueAtUsageLimit": true`). Compruébelo en su versión: el nombre exacto puede variar.
4. **Crear los archivos de la pestaña Configuración Claude Code** (AGENTS.md, CLAUDE.md, `.claude/agents/`, `.claude/settings.json`, `scripts/agents/`) o pedirle al orquestador que lo haga como tarea T-00.1 a partir de `docs/PLAN_REMEDIACION.md`.
5. **Crear las etiquetas de GitHub** `agente`, `seguridad`, `esquema`, `necesita-humano`, `fase-m1` … `fase-3`, y proteger `main` (PR obligatorio, CI verde obligatorio, sin push directo).
6. **Lanzar el orquestador** dentro de tmux: `tmux new -s agentes` y luego `./scripts/agents/run-orchestrator.sh`. Se puede cerrar la conexión; tmux mantiene la sesión viva.
7. **Revisar una vez al día:** issues con etiqueta `necesita-humano`, PR que piden revisión humana y `docs/agents/BACKLOG.md`.

## Convenciones comunes para los agentes

Las reglas obligatorias, la definición de hecho y las prohibiciones viven en el archivo `AGENTS.md` de la raíz del repositorio, que Claude Code carga en cada sesión a través de `CLAUDE.md`. Su contenido completo está en la pestaña Configuración Claude Code. Ya no hace falta pegar ningún bloque en las órdenes: cada orden del plan se ejecuta tal cual.

## Equipo de agentes de Claude Code

Nueve subagentes especialistas y un orquestador cubren todo el backlog. Cada uno es un archivo en `.claude/agents/` con su modelo, herramientas y permisos (definiciones completas en la pestaña Configuración Claude Code). Se asigna por área de código y por riesgo: lo criptográfico, legal o de aislamiento de datos va a Opus; lo rutinario, a Sonnet para ahorrar límite de uso.

| Agente | Modelo | Ámbito exclusivo | Por qué este reparto |
| --- | --- | --- | --- |
| `orquestador` | Opus | Backlog, estado, delegación, PR e issues. No escribe código de producto. | Necesita razonar sobre dependencias y decidir qué se puede paralelizar. |
| `db-postgres` | Opus | `backend/prisma/`, migraciones SQL, RLS, roles, scripts de migración de datos | Un error aquí filtra datos entre departamentos o corrompe la auditoría. |
| `pdf-pades-python` | Opus | `python-pdf-engine/`, `tools/biometric-escrow/`, `tools/audit-verify/`, PKI de prueba | PAdES, TSA, OCSP y criptografía: código con validez legal. |
| `backend-node` | Sonnet (Opus si la tarea lleva revisión de seguridad) | `backend/src/` salvo Prisma, API, trabajos programados, conectores HIS | Mucho volumen de código estándar de Express y TypeScript. |
| `frontend-pwa` | Sonnet (Opus para T-01.2a y T-07.1) | `frontend-tablet/`: UI, service worker, Dexie, WebCrypto | React y PWA; las dos tareas de cifrado suben de modelo. |
| `windows-agent` | Sonnet | `windows-agent/`, empaquetado, MSI, servicio, impresora virtual | Ecosistema Windows muy específico y aislado del resto. |
| `devops-infra` | Sonnet | `docker-compose*.yml`, `proxy/`, `scripts/` (salvo `scripts/agents/`), `.github/workflows/`, observabilidad | Configuración declarativa con pruebas automatizables. |
| `qa-e2e` | Sonnet | `e2e-tests/`, infraestructura de tests, pruebas de carga (k6) | Separa a quien escribe el código de quien lo prueba de punta a punta. |
| `security-reviewer` | Opus | Solo lectura: revisa PR y comenta. No edita archivos. | Un revisor que no ha escrito el código detecta lo que el autor no ve. |
| `docs-compliance` | Sonnet | `docs/`, README, guías, EIPD, matriz ENS, ADR | Redacción técnica y de cumplimiento a partir del código ya hecho. |

Reglas de ámbito: un agente solo modifica archivos de su ámbito exclusivo. Si una tarea necesita tocar otra área, el backlog la divide en subtareas para cada agente. Si aun así hace falta un cambio pequeño fuera del ámbito (por ejemplo, una variable nueva en `.env.example`), se permite y se justifica en el PR.

## Protocolo de ejecución autónoma

Todo el estado vive en el repositorio, no en la memoria de una sesión. Así, cualquier interrupción (límite de uso, contexto lleno, caída de la máquina) se recupera leyendo archivos, sin rehacer trabajo.

### Fuentes de verdad

- `docs/PLAN_REMEDIACION.md`: este plan exportado. Contiene las órdenes de cada tarea.
- `docs/agents/BACKLOG.md`: una fila por tarea con estado (`pendiente`, `en_curso`, `en_revision`, `bloqueada`, `hecha`), agente, rama, PR y fecha. Solo lo edita el orquestador, en la rama agents/estado con push directo (sin PR), para no generar un PR por cada cambio de estado.
- `docs/historial-tareas/<ID>.md`: diario de cada tarea (plantilla en la pestaña Configuración Claude Code): objetivo, pasos hechos con su commit, **siguiente paso**, decisiones y bloqueos.
- Git: la rama `pd-XX/<ID>` y sus commits son el progreso real.

### Ciclo del orquestador

1. Lee BACKLOG.md y los PR abiertos (`gh pr list`). Marca `hecha` las tareas cuyo PR esté fusionado.
2. Elige tareas `pendiente` cuyas dependencias estén todas `hecha`, por orden de fase y luego de ID.
3. Aplica los límites de paralelismo (abajo) y delega cada tarea a su agente con `isolation: worktree` y esta orden: «Ejecuta la tarea \<ID> de docs/PLAN\_REMEDIACION.md. Estado en docs/historial-tareas/\<ID>.md.»
4. Cuando el agente termina, comprueba la definición de hecho, lanza `security-reviewer` si la columna Revisión incluye SR y actualiza BACKLOG.md.
5. Fusión: si la CI y la revisión de seguridad están en verde, etiqueta el PR `listo-para-fusionar` (y además `necesita-humano` si la tarea exige revisión humana) y sigue con otra tarea. Ningún agente fusiona: sin protección de rama en `main` (plan gratuito de GitHub), todas las PR las fusiona una persona.
6. Repite hasta que no queden tareas desbloqueadas. Entonces escribe un resumen en `docs/agents/INFORME.md` y termina.

### Límites de paralelismo

- Máximo 3 tareas `en_curso` a la vez.
- Máximo 1 tarea con marca **Esquema** (toca `schema.prisma` o migraciones) en curso o en revisión. Las migraciones se serializan siempre, para evitar conflictos de orden.
- Nunca dos tareas del mismo agente sobre el mismo directorio a la vez.
- Antes de abrir el PR, el agente actualiza su rama con `main` (merge, no rebase) y vuelve a ejecutar los tests.

### Puntos de control obligatorios

Cada agente, después de cada paso lógico (y como máximo cada 20 minutos de trabajo):

1. Hace commit `wip(<ID>): <qué se hizo>` y `git push` de la rama.
2. Actualiza `docs/historial-tareas/<ID>.md`: paso hecho, hash del commit y **siguiente paso** concreto.

Un hook `Stop` impide terminar con cambios sin commit (pestaña Configuración Claude Code).

### Qué hacer cuando se agota el límite de uso

Instrucción para todos los agentes (también en AGENTS.md): **si se agota el límite de uso o de tokens, el trabajo no se abandona ni se da por terminado. Se espera a que el límite se restablezca y se continúa exactamente desde el «Siguiente paso» del archivo de estado, sin repetir pasos ya registrados en commits.**

Esto se garantiza en tres capas, de la más simple a la de respaldo:

1. **Continuación nativa de Claude Code.** Con *Continue automatically at usage limit* activado, al llegar al límite de sesión Claude Code espera en la sesión abierta y retoma la tarea al restablecerse. Requisito: la sesión debe seguir abierta, por eso se ejecuta dentro de tmux en una máquina que no se suspende. En la app de escritorio, la casilla equivalente es *Auto-continue when limits reset*.
2. **Script vigilante `scripts/agents/run-orchestrator.sh`.** La espera nativa tiene límites: no cubre el límite semanal cuando el restablecimiento está a más de 24 horas, deja de reintentar tras varios topes seguidos y se pierde si el proceso muere. El script relanza el orquestador en modo no interactivo (`claude -p`). Si la salida indica límite de uso, duerme hasta la hora de restablecimiento (o en intervalos de 30 minutos si no la puede leer) y vuelve a lanzar con una orden de reanudación. Si es otro error, reintenta 3 veces con espera creciente y después abre un issue `necesita-humano`.
3. **Reanudación sin memoria.** Aunque la conversación se pierda del todo, la orden de reanudación hace que el orquestador relea BACKLOG.md y los archivos de estado. Cada subagente retoma su tarea desde el último punto de control.

Lo mismo se aplica cuando se llena la ventana de contexto: tras la compactación automática, el agente relee su archivo de estado antes de seguir.

### Cuándo parar y pedir ayuda

Un agente marca su tarea `bloqueada`, abre un issue `necesita-humano` con la pregunta concreta y pasa a otra tarea cuando:

- La orden contradice el código real o una decisión de un ADR.
- Necesita una decisión de la sección Decisiones pendientes que no está tomada.
- Necesita credenciales, un servicio externo real o una tarea H-xx no terminada.
- Los tests fallan tres veces seguidas por la misma causa sin un arreglo claro.

## Hoja de ruta por fases

El trabajo se ordena en 4 fases con un hito de salida cada una, precedidas de la fase −1 de preparación (sección siguiente), que no aparece en el diagrama. Una fase empieza cuando se cumple el hito anterior; PD-10 avanza en paralelo desde el principio. No se fijan fechas: dependen del tamaño del equipo y de lo que revelen las tareas de reconocimiento.

| Fase | Contenido | Hito de salida |
| --- | --- | --- |
| −1 Preparación | T-00.x | Equipo de agentes, backlog, PKI de prueba, CI y especificaciones en main |
| 0 Legal y custodia | PD-01, PD-03 | Firmas con valor legal, biometría custodiada |
| 1 Plataforma segura | PD-02, PD-05, PD-06, PD-09 | Listo para piloto con pacientes reales |
| 2 Producto clínico | PD-04, PD-07, PD-08 | Auditoría externa de seguridad superada |
| 3 Escala y cierre | Alta disponibilidad, ENS y EIPD validadas | Producción general |

PD-10 (RGPD y ENS) avanza en paralelo desde la fase 0.

Dependencias que obligan a este orden:

- PD-03 (TSA) antes de PD-08: el anclaje de la auditoría usa la misma TSA.
- PD-02 (PostgreSQL) antes de PD-04, PD-07 y PD-08: las tablas nuevas (outbox, dispositivos, anclas) se crean ya en PostgreSQL y con RLS.
- PD-01 antes de PD-07: la cola offline debe guardar ya el sobre biométrico v2.
- PD-06 antes de PD-05 y PD-07: los agentes y las tablets necesitan confiar en la CA interna.
- Dentro de cada PD, la tarea T-xx.0 de reconocimiento va siempre primero; el resto puede repartirse entre varios agentes en paralelo si no tocan los mismos archivos.

## Fase −1 Preparación

**Va antes de la fase 0 y desbloquea todo lo demás.** Crea la infraestructura compartida que, si no, cada agente reinventaría a su manera. Hito de salida: los 9 agentes, el backlog, la PKI de prueba, la CI y las especificaciones comunes están en `main`.

1. **T-00.1 Bootstrap del equipo de agentes** · `orquestador` · revisión humana. Orden: «Crea en la raíz AGENTS.md y CLAUDE.md (con la línea `@AGENTS.md`), `.claude/agents/*.md`, `.claude/settings.json`, `scripts/agents/run-orchestrator.sh`, `scripts/agents/checkpoint-guard.sh`, `scripts/agents/protect-paths.sh` y la plantilla `docs/historial-tareas/_PLANTILLA.md`, copiando literalmente los contenidos de la sección Configuración de Claude Code de docs/PLAN\_REMEDIACION.md. Crea la rama agents/estado y genera en ella docs/agents/BACKLOG.md con todas las filas de la tabla del Backlog de agentes, en estado `pendiente`, y marca T-00.1 como `en_revision`.»
   - Aceptación: `claude --agent orquestador -p "lista los agentes disponibles"` devuelve los 10; BACKLOG.md tiene una fila por tarea; los scripts pasan `shellcheck`.
2. **T-00.2 Registro de decisiones** · `docs-compliance` · revisión humana. Orden: «Crea docs/adr/ con la plantilla MADR y un ADR por cada fila de Decisiones pendientes (ADR-0001 a ADR-0008), en estado `propuesta`, con las opciones y la recomendación del plan. Los agentes no ejecutan tareas bloqueadas por un ADR hasta que una persona lo marque `aceptada`.»
3. **T-00.3 PKI de prueba compartida** · `pdf-pades-python` · revisión SR. Orden: «Crea tests/pki/ con un generador (Python, cryptography) que produzca de forma reproducible: CA raíz, CA intermedia, certificado de sello de departamento, CA de agentes, certificado TLS de servidor, TSA RFC 3161 de prueba y respondedor OCSP de prueba (como servicios en un docker-compose.test.yml o con pyHanko testing tools). Expón fixtures para pytest y un helper Node para jest que lean los mismos archivos. Nada de esto se usa fuera de tests.»
   - Aceptación: un PDF firmado en tests con esta PKI valida con pyHanko; el helper de Node carga los certificados.
4. **T-00.4 CI base** · `devops-infra`. Orden: «Reorganiza .github/workflows/ci.yml en jobs paralelos por paquete con caché, añade el servicio postgres:16 disponible para los tests (aún opcional), un job `e2e-smoke` (vacío hasta T-09.3) y marca como obligatorios en la protección de rama los checks de tipos, lint y tests.»
5. **T-00.5 Auditoría de licencias** · `docs-compliance` · revisión humana. Orden: «Genera el inventario de licencias de las dependencias de los tres servicios (license-checker, pip-licenses). Señala toda licencia copyleft fuerte. PyMuPDF es AGPL-3.0: describe en docs/LICENCIAS.md las dos salidas (licencia comercial de Artifex o sustitución por pypdf/pikepdf para aplanado y pypdfium2 para renderizado) y el esfuerzo de cada una. Añade a la CI un chequeo que falle si entra una licencia no permitida.»
6. **T-00.6 Máquina de estados del documento** · `backend-node` · Esquema. Orden: «Implementa el Anexo A de docs/PLAN\_REMEDIACION.md como módulo único `backend/src/domain/documentState.ts`: enum de estados, tabla de transiciones permitidas con el actor que puede provocarlas y una función `transition(doc, evento, actor)` que lanza error si no está permitida y registra la auditoría. Migración para el enum. Todo cambio de estado del código existente pasa por esta función.»
   - Aceptación: test que recorre la matriz completa de estados × eventos.
7. **T-00.7a Configuración validada del backend** · `backend-node`. Orden: «Centraliza toda la configuración en `backend/src/config.ts` con zod según el Anexo C; el proceso no arranca si falta una variable obligatoria o tiene un valor inválido. Genera `.env.example` a partir del esquema.»
8. **T-00.7b Configuración validada del motor** · `pdf-pades-python`. Orden: igual que T-00.7a con pydantic-settings en `python-pdf-engine/settings.py`.
9. **T-00.8 Contratos** · `backend-node`. Orden: «Crea docs/contracts/ con los JSON Schema del Anexo B (sobre biométrico v2, eventos de auditoría, mensaje outbox) y el esqueleto OpenAPI 3.1 de la API existente generado desde las rutas. Añade validación en CI de que los ejemplos cumplen los esquemas.»
10. **T-00.9 Línea base de rendimiento** · `qa-e2e`. Orden: «Crea e2e-tests/load/ con escenarios k6 de los objetivos no funcionales (subida de PDF, apertura en tablet, firma y sellado, 40 tablets en WebSocket). Ejecútalos contra el stack actual y guarda los resultados en docs/rendimiento-base.md como referencia.»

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

### Tareas para agentes

1. **T-01.0 Reconocimiento.** Orden: «Localiza todo el código que lee, escribe o usa `volumes/keys`, la clave biométrica o cualquier función de descifrado en backend/, python-pdf-engine/ y tools/biometric-escrow/. Entrega un informe en docs/pd-01-recon.md: qué clave hay en el servidor (pública, privada o ambas), qué algoritmo usa el frontend para cifrar, qué se incrusta en el PDF y si existe AAD ligado al documento. No cambies código.»
   - Aceptación: informe con rutas y líneas exactas.
2. **T-01.1 Eliminar la privada del servidor.** Orden: «Haz que el backend cargue solo una clave pública (PEM o JWK) desde un Docker secret `biometric_public_keys` (lista JSON de `{keyId, publicKey, activeFrom, custodianSignature}`). Elimina cualquier carga, generación o uso de clave privada biométrica en backend/ y python-pdf-engine/. Si al arrancar se detecta una privada en `volumes/keys`, el backend no arranca y registra un error que remite a docs/IT\_DEPLOYMENT\_GUIDE.md.»
   - Aceptación: `grep` de «private» en rutas de clave biométrica del servidor sin resultados; test que verifica que el arranque falla con privada presente.
3. **T-01.2 Sobre cifrado v2 con AAD.** Orden: «En frontend-tablet/, implementa `encryptBiometric(vector, {documentId, pdfSha256, keyId})` con WebCrypto: AES-256-GCM con clave aleatoria, envoltura RSA-OAEP-SHA256 (o HPKE si hay librería auditada), AAD = documentId|pdfSha256|keyId. Formato del sobre: JSON versionado `{v:2, keyId, alg, wrappedKey, iv, aad, ciphertext}` en base64url. Mantén la lectura del formato v1 para firmas antiguas. El backend rechaza sobres cuyo pdfSha256 no coincida con el documento.»
   - Aceptación: tests Vitest de cifrado; test jest de rechazo por hash distinto; test de la herramienta de custodia que descifra un sobre v2 y falla con AAD alterado.
4. **T-01.3 Incrustar el sobre bajo el sello.** Orden: «En python-pdf-engine/, incrusta el sobre v2 como archivo adjunto `biometric-envelope.json` (AFRelationship=Data) antes de aplicar el sello PAdES. Añade un endpoint de verificación que confirme que el adjunto está cubierto por el rango de bytes firmado.»
   - Aceptación: test pytest que altera el adjunto y comprueba que la firma deja de validar.
5. **T-01.4 Ceremonia de claves.** Orden: «En tools/biometric-escrow/, añade los comandos `generate` (genera par, reparte 2 de 3, exporta la pública firmada por el custodio y borra la privada de memoria), `rotate` y `decrypt --acta`. Documenta la ceremonia paso a paso en docs/CEREMONIA\_CLAVES.md: equipo aislado, testigos, dónde se guarda cada participación (sobre lacrado, caja fuerte distinta) y plantilla de acta.»
   - Aceptación: test que reconstruye con 2 de 3 y falla con 1; documento revisado por un humano.
6. **T-01.5 Copias y documentación.** Orden: «Actualiza README, IT\_DEPLOYMENT\_GUIDE y scripts de copia: `volumes/keys` deja de existir; se respalda solo el historial de claves públicas.»

### Pruebas en CI

- Cifrado y descifrado de extremo a extremo con un par de claves de prueba generado en el propio test.
- Test negativo: sobre de un documento A presentado con el documento B debe fallar.

## PD-02 Migración a PostgreSQL y aislamiento multi-tenant

**Prioridad: alta · Fase 1.** PostgreSQL 16 con Row-Level Security sustituye a SQLite y convierte el aislamiento entre departamentos en una garantía de la base de datos, no solo del código.

### Problema

- SQLite admite un solo escritor: con muchas tablets, WebSocket y subidas simultáneas aparecen `SQLITE_BUSY` y latencias.
- No hay alta disponibilidad ni posibilidad de varias instancias del backend.
- Copiar `volumes/db` en caliente puede producir una copia corrupta.
- El aislamiento entre tenants depende de que cada consulta Prisma recuerde filtrar por `tenantId`. Un olvido es una fuga de datos clínicos entre departamentos.

### Solución propuesta

1. **PostgreSQL 16** en un contenedor propio, red interna, sin puertos publicados, volumen dedicado y usuario de aplicación sin privilegios de superusuario ni de `BYPASSRLS`.
2. **Row-Level Security** en todas las tablas con `tenant_id`: política `tenant_id = current_setting('app.tenant_id')::uuid`. El backend abre una transacción por petición y ejecuta `SET LOCAL app.tenant_id`. Si el código olvida un filtro, la BD devuelve cero filas en lugar de datos de otro departamento.
3. **Rol separado para SuperAdmin** con política propia, y otro rol solo para migraciones.
4. **Copias consistentes**: `pg_dump` diario cifrado y archivado WAL continuo (pgBackRest o WAL-G) para recuperar a un punto en el tiempo. Prueba de restauración automática semanal.
5. **Preparado para escalar**: backend sin estado (sesiones en JWT, nada en memoria), adaptador Redis de Socket.io para varias instancias, y PgBouncer si se superan unas decenas de conexiones.
6. **Ficheros PDF fuera de la BD**, en `volumes/uploads` con nombre = hash, o en un almacenamiento S3 on-premise (MinIO) si el volumen crece. La BD guarda solo metadatos y hash.

Se mantiene SQLite solo para desarrollo rápido si el equipo lo quiere; la CI debe ejecutar los tests contra PostgreSQL.

### Tareas para agentes

1. **T-02.0 Reconocimiento.** Orden: «Inventaria backend/prisma/schema.prisma: modelos, cuáles tienen tenantId, índices, tipos específicos de SQLite y consultas `$queryRaw`. Lista en docs/pd-02-recon.md cada consulta Prisma que no filtra por tenantId y por qué.»
2. **T-02.1 Proveedor PostgreSQL.** Orden: «Cambia el datasource de Prisma a postgresql. Añade el servicio `db` (postgres:16-alpine) a docker-compose.yml con healthcheck, volumen `volumes/pg`, contraseña como Docker secret y sin `ports`. Regenera las migraciones como línea base nueva (`0001_init_postgres`). Convierte ids a uuid, fechas a timestamptz y campos JSON a jsonb.»
   - Aceptación: `npx prisma migrate deploy` limpio en una BD vacía; todos los tests jest pasan contra PostgreSQL.
3. **T-02.2 Tests contra PostgreSQL.** Orden: «Sustituye la BD SQLite temporal por archivo de jest por Testcontainers (o un servicio postgres en CI) con un esquema por archivo de test. Actualiza .github/workflows/ci.yml.»
4. **T-02.3 Row-Level Security.** Orden: «Crea una migración SQL que active RLS y FORCE RLS en cada tabla con tenant\_id, con política basada en `current_setting('app.tenant_id', true)`. Crea los roles `app_user` (sin BYPASSRLS), `app_superadmin` y `app_migrator`. En el backend, añade un middleware que, tras autenticar, envuelva la petición en `prisma.$transaction` y ejecute `SET LOCAL app.tenant_id`. Usa una extensión de Prisma Client para que sea imposible consultar fuera de ese contexto.»
   - Aceptación: test que crea dos tenants, autentica como A y demuestra que ninguna ruta de la API devuelve datos de B, incluso llamando al repositorio sin filtro.
5. **T-02.4 Migración de datos.** Orden: «Escribe scripts/migrate-sqlite-to-pg.ts: lee la BD SQLite existente, copia tabla a tabla en orden de dependencias, verifica recuentos y hashes por tabla, y recalcula la cadena de auditoría para comprobar que sigue íntegra. Modo `--dry-run` obligatorio antes del real.»
   - Aceptación: test con una BD SQLite de ejemplo; informe de verificación sin diferencias.
6. **T-02.5 Copias y restauración.** Orden: «Sustituye en scripts/ la copia de volumes/db por pg\_dump cifrado con age o gpg y archivado WAL con pgBackRest. Añade scripts/restore-test.sh que restaura en un contenedor temporal y ejecuta comprobaciones de integridad (recuentos, cadena de auditoría, un PDF al azar valida).»
7. **T-02.6 Escalado horizontal.** Orden: «Añade el adaptador @socket.io/redis-adapter detrás de una variable `REDIS_URL` opcional y un servicio redis en compose (perfil `ha`). Verifica que no queda estado en memoria del proceso (colas, sesiones, bloqueos) y documenta los que haya.»

### División para agentes

T-02.1 y T-02.3 son demasiado grandes para una sesión y cruzan ámbitos. Se ejecutan así (las órdenes de arriba siguen siendo la referencia):

- **T-02.1a** `devops-infra`: servicio `db` en compose, secreto de contraseña, healthcheck, volumen, sin puertos.
- **T-02.1b** `db-postgres` · Esquema: datasource PostgreSQL, tipos (uuid, timestamptz, jsonb) y migración base `0001_init_postgres`.
- **T-02.1c** `backend-node`: adaptar `$queryRaw`, ordenaciones y comparaciones que dependían de SQLite; todos los tests en verde contra PostgreSQL.
- **T-02.3a** `db-postgres` · Esquema: migración con RLS, FORCE RLS, políticas y roles `app_user`, `app_superadmin`, `app_migrator`.
- **T-02.3b** `backend-node`: middleware de contexto de tenant con `SET LOCAL` y extensión de Prisma Client que impide consultar fuera de él.
- **T-02.3c** `qa-e2e`: test de fuga entre tenants generado recorriendo todas las rutas del router.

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

### Tareas para agentes

1. **T-03.0 Reconocimiento.** Orden: «Describe en docs/pd-03-recon.md qué nivel PAdES produce hoy python-pdf-engine (B-B, B-T, B-LT), cómo se configura la TSA, qué pasa si la TSA falla y si se incrusta DSS. Adjunta la salida de `pyhanko sign validate --pretty-print` de un PDF de ejemplo.»
2. **T-03.1 Sellado B-LT.** Orden: «Configura pyHanko para firmar con `embed_validation_info=True`, `use_pades_lta=False` en la firma inicial, un `ValidationContext` con las raíces de confianza configuradas y `fetchers` de OCSP y CRL. Añade la variable `PADES_LEVEL` (B-T | B-LT | B-LTA, por defecto B-LT en producción). Si la red no permite OCSP, admite CRL precargadas desde `volumes/engine-cert/crl/`.»
   - Aceptación: un PDF de prueba valida como B-LT con pyHanko usando una CA y TSA de test generadas en la suite.
3. **T-03.2 TSA obligatoria con cola.** Orden: «Añade `TSA_REQUIRED=true` (por defecto en producción) y `TSA_URLS` (lista ordenada). Si ninguna responde, el backend marca el documento como `PENDIENTE_SELLO_TIEMPO`, no lo entrega como definitivo y lo reintenta con retroceso exponencial (1 min a 1 h). Alerta a IT tras 30 minutos sin TSA. La interfaz de la tablet muestra «firmado, pendiente de sello de tiempo».»
   - Aceptación: test de integración con toxiproxy que corta la TSA, comprueba el estado pendiente y la recuperación al volver.
4. **T-03.3 Ampliación LTA programada.** Orden: «Crea en el backend un trabajo diario que seleccione los documentos cuyo último sello de tiempo caduque en menos de 180 días, llame a un endpoint nuevo del motor `/pdf/extend-lta` (añade DSS actualizado y DocTimeStamp) y guarde la nueva versión conservando las anteriores. Registra cada ampliación en la auditoría.»
   - Aceptación: test con un certificado de TSA de prueba a punto de caducar.
5. **T-03.4 Autovalidación.** Orden: «Tras cada sellado o ampliación, valida el PDF con pyHanko y guarda el informe JSON junto al documento. Si la validación falla, el documento queda en `ERROR_SELLADO`, no se entrega y se alerta.»
6. **T-03.5 Firma con HSM o PKCS#11.** Orden: «Añade soporte opcional `SIGNER_BACKEND=pkcs11` con `PKCS11_MODULE`, `PKCS11_SLOT` y el PIN como Docker secret, usando `pyhanko.sign.pkcs11`. Mantén .p12 como alternativa, cifrado en reposo.»
7. **T-03.6 Control de reloj.** Orden: «Añade a verify-containers.sh y al endpoint de salud una comprobación de deriva NTP; documenta en la guía de IT que el host debe sincronizar con los NTP del hospital.»

### Pruebas en CI

- PKI de prueba completa (CA raíz, intermedia, certificado de sello, TSA y OCSP de test) generada en la suite.
- Validación B-LT y B-LTA de los PDF producidos.
- Test de TSA caída incluido en un job de integración nocturno.

## PD-04 Integración con HIS e identificación del paciente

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

### Tareas para agentes

1. **T-04.0 Descubrimiento con el cliente (humano).** Antes de programar, IT del hospital debe indicar qué HIS usa, qué interfaces expone (FHIR, HL7 v2, carpeta, API propia) y el identificador de paciente de referencia. Plantilla de preguntas en docs/pd-04-preguntas-his.md (la redacta el agente).
2. **T-04.1 Modelo de datos.** Orden: «Añade a Document los campos `patientMrn`, `encounterId`, `patientDisplayName`, `documentType`, `sourceSystem`, `externalId` y `identificationMethod` (API | FILENAME | QR | TEXT | MANUAL). Migración Prisma nueva. Los documentos sin paciente identificado quedan en estado `PENDIENTE_IDENTIFICACION` y no aparecen en la bandeja de firma.»
3. **T-04.2 Extractores de identificación.** Orden: «Implementa en el backend una interfaz `PatientIdentifier` con las estrategias nombre de archivo (plantilla configurable por tenant y regex validada), QR/DataMatrix (endpoint nuevo del motor con zxing-cpp o pyzbar sobre la primera página) y API. La configuración por tenant elige el orden. Cada estrategia devuelve el resultado y su confianza.»
   - Aceptación: tests por estrategia con PDF de ejemplo; test de que un nombre de archivo no válido acaba en `PENDIENTE_IDENTIFICACION`.
4. **T-04.3 API de entrada para el HIS.** Orden: «Crea `POST /api/v1/integrations/documents` (multipart: PDF + metadatos JSON) autenticada con credencial de integración por tenant (OAuth2 client credentials o mTLS). Valida con zod y exige idempotencia por `externalId`. Publica el contrato en OpenAPI 3.1 en docs/api/.»
5. **T-04.4 Confirmación en la tablet.** Orden: «En frontend-tablet/, añade antes del lienzo de firma una pantalla de confirmación con nombre, NHC parcial y tipo de documento. El profesional confirma; opcionalmente (configurable por plantilla) el paciente introduce su fecha de nacimiento y se compara con la del HIS. La confirmación se registra en la auditoría.»
6. **T-04.5 Outbox y conectores de salida.** Orden: «Crea la tabla `outbox` y un trabajador con reintentos exponenciales, cola de mensajes muertos y panel en IT. Implementa los adaptadores `FolderConnector`, `FhirConnector` (DocumentReference + Binary, autenticación configurable) y `Hl7MdmConnector` (MLLP, ACK obligatorio). Cada tenant configura uno o varios.»
   - Aceptación: tests con un servidor FHIR de prueba (HAPI FHIR en contenedor) y un receptor MLLP simulado; test de reintento tras caída.
7. **T-04.6 Conciliación.** Orden: «Añade un informe diario para IT: documentos recibidos, firmados, entregados al HIS y pendientes por cada estado, con alerta si algo lleva más de 24 h sin entregar.»

### División para agentes

- **T-04.0** lo hace una persona (H-04); `docs-compliance` solo redacta la plantilla de preguntas.
- **T-04.2a** `backend-node`: interfaz `PatientIdentifier` y estrategias de nombre de archivo y API. **T-04.2b** `pdf-pades-python`: endpoint de lectura QR/DataMatrix.
- **T-04.5a** `backend-node` · Esquema: tabla `outbox`, trabajador, reintentos y cola de mensajes muertos.
- **T-04.5b** `backend-node`: `FolderConnector`.
- **T-04.5c** `backend-node`: `FhirConnector`, con test contra HAPI FHIR en contenedor.
- **T-04.5d** `backend-node`: `Hl7MdmConnector` con receptor MLLP simulado.
- **T-04.5e** `frontend-pwa`: panel de IT de la bandeja de salida (pendientes, errores, reintentar).
- Solo se construye en primer lugar el conector que decida el ADR del conector HIS; los demás quedan `pendiente` hasta que un cliente lo necesite.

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

### Tareas para agentes

1. **T-05.0 Reconocimiento.** Orden: «Documenta en docs/pd-05-recon.md cómo se autentica hoy windows-agent (¿una AGENT\_KEY por PC, por tenant o global?), qué valida el backend, cómo detecta archivos completos y qué hace con errores.»
2. **T-05.1 CA interna de agentes y registro.** Orden: «En el backend, crea una CA intermedia de agentes (clave en Docker secret) y los endpoints `POST /api/v1/agents/enrollment-codes` (IT, devuelve código de un solo uso de 15 min) y `POST /api/v1/agents/enroll` (código + CSR → certificado de 1 año con tenantId y agentId en la extensión SAN URI). Modelo `Agent` con estado, última conexión, versión y hostname. Revocación desde el panel de IT.»
   - Aceptación: test de registro, de código reutilizado (rechazado) y de agente revocado (rechazado en la siguiente subida).
3. **T-05.2 mTLS en el proxy.** Orden: «Configura nginx con `ssl_verify_client optional` solo en la ubicación `/api/v1/agents/upload`, pasando el certificado verificado al backend en una cabecera que el proxy sobrescribe siempre. El backend obtiene tenant y agente del certificado y comprueba que no está revocado. Elimina AGENT\_KEY tras un periodo de transición configurable.»
4. **T-05.3 Subida robusta.** Orden: «En windows-agent/, espera a tamaño estable durante 2 s y apertura exclusiva; valida la cabecera %PDF y un tamaño máximo; calcula SHA-256; sube con cabecera `Idempotency-Key`; mueve a `enviados/` o `errores/`; mantén una cola local persistente con reintentos. El backend rechaza duplicados por hash + agente.»
5. **T-05.4 Empaquetado como servicio.** Orden: «Genera un ejecutable único con Node SEA, instálalo como servicio con WinSW o node-windows y crea un MSI con WiX que: instala el servicio, crea la impresora virtual con guardado automático en `C:\ProgramData\ClinicalPrintSign\spool\{tenant}`, pide el código de registro y confía en la CA interna. Documenta la instalación silenciosa por GPO e Intune.»
6. **T-05.5 Actualización firmada.** Orden: «Añade `GET /api/v1/agents/manifest` (versión, URL, sha256, firma Ed25519). El agente comprueba cada 6 h, verifica la firma con una clave pública incrustada y se actualiza fuera del horario configurado como crítico.»
7. **T-05.6 Panel de agentes.** Orden: «En el panel de IT, lista de agentes con estado, última conexión, versión y botones de revocar y generar código. Alerta si un agente lleva más de 24 h sin conectar en horario laboral.»

### División para agentes

- **T-05.2a** `devops-infra`: mTLS opcional en nginx solo en la ruta de subida, cabecera sobrescrita siempre. **T-05.2b** `backend-node`: lectura del certificado, comprobación de revocación y retirada progresiva de AGENT\_KEY.
- **T-05.3a** `windows-agent`: detección de archivo completo, validación, cola local, subida idempotente. **T-05.3b** `backend-node`: rechazo de duplicados por hash y agente.
- **T-05.4a** `windows-agent`: ejecutable único con Node SEA y servicio de Windows (WinSW).
- **T-05.4b** `windows-agent`: MSI con WiX que instala el servicio, crea la impresora virtual con guardado automático y pide el código de registro.
- **T-05.4c** `devops-infra`: job de compilación y firma del MSI en un runner Windows de GitHub Actions (la firma de código real la configura una persona, H-07).
- **T-05.4d** `docs-compliance`: guía de despliegue silencioso por GPO e Intune.
- **T-05.5a** `backend-node`: endpoint del manifiesto firmado. **T-05.5b** `windows-agent`: actualizador que verifica la firma.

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

### Tareas para agentes

1. **T-06.1 Certificados configurables.** Orden: «Haz que el proxy cargue `TLS_CERT_FILE`, `TLS_KEY_FILE` y `TLS_CHAIN_FILE` desde Docker secrets. `setup-install.sh` solo genera autofirmados con la bandera `--dev-selfsigned` y avisa en rojo de que no es apto para producción. El backend expone en el endpoint de salud si el certificado es autofirmado y cuántos días le quedan.»
2. **T-06.2 Perfil ACME opcional.** Orden: «Añade un perfil de compose `pki` con smallstep/step-ca y un contenedor de renovación (step CLI o certbot con servidor ACME propio) que renueve y recargue nginx sin corte (`nginx -s reload`). Documenta cómo exportar la raíz para el MDM.»
3. **T-06.3 Endurecimiento TLS.** Orden: «Aplica en nginx el perfil intermediate de Mozilla, HSTS max-age=31536000 sin preload, desactiva TLS 1.0/1.1, añade OCSP stapling condicional. Añade a verify-containers.sh una prueba con `openssl s_client` que falle si se negocia un protocolo o suite débil.»
4. **T-06.4 Guía de MDM.** Orden: «Redacta docs/GUIA\_MDM\_TABLETS.md: distribución de la raíz en iPadOS y Android Enterprise, modo quiosco con la PWA, políticas de bloqueo y borrado remoto, y comprobación de que el service worker se registra.»
5. **T-06.5 Alertas de caducidad.** Orden: «Añade un trabajo diario que compruebe la caducidad del certificado TLS, de los certificados de sello por tenant y de la CA de agentes, y notifique a IT a 30 y 7 días (correo SMTP interno y aviso en el panel).»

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

### Tareas para agentes

1. **T-07.0 Reconocimiento.** Orden: «Documenta en docs/pd-07-recon.md qué guarda hoy Dexie (tablas, campos), si cifra algo, cuándo borra, y cómo sincroniza la cola offline (orden, reintentos, conflictos).»
2. **T-07.1 Almacén cifrado.** Orden: «En frontend-tablet/, crea un módulo `secureStore` sobre Dexie que cifre con AES-256-GCM cada registro usando una clave de dispositivo no extraíble, envuelta con una clave derivada del PIN (PBKDF2-SHA256, 600.000 iteraciones, o Argon2id vía WASM). Migra todas las tablas con datos clínicos a `secureStore`. Al cerrar sesión, caducar o recibir revocación: borrado de la BD y de la clave.»
   - Aceptación: test Vitest que inspecciona IndexedDB y no encuentra texto en claro de un PDF ni del nombre del paciente.
3. **T-07.2 Límites de caché.** Orden: «Añade configuración por tenant `offlineMaxDocuments`, `offlineTtlHours` y `offlineMaxHoursWithoutSync`. El service worker y la cola respetan los límites y purgan lo caducado al iniciar y cada 15 min.»
4. **T-07.3 Sincronización con conflictos.** Orden: «El envío de una firma incluye `documentVersion`, `documentSha256`, `deviceTime` y `clockSkewMs`. El backend acepta solo si el documento está en estado firmable y coinciden versión y hash; si no, responde 409 con motivo y la tablet muestra el conflicto. Toda decisión se audita. La operación es idempotente por id de firma.»
   - Aceptación: tests para documento anulado, documento reemplazado, firma duplicada y desfase excesivo.
5. **T-07.4 Desfase de reloj.** Orden: «En cada conexión, la tablet mide el desfase con la cabecera Date del servidor (o un endpoint `/api/time`) y lo guarda. Si supera 5 minutos, desactiva la firma offline y lo muestra.»
6. **T-07.5 Revocación de dispositivo.** Orden: «Añade el modelo `Device` (registro de tablet, última conexión, estado) y la acción «revocar» en el panel de IT; la tablet revocada borra todo al reconectar y vuelve a la pantalla de registro.»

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

### Tareas para agentes

1. **T-08.1 Solo anexión.** Orden: «En una migración de PostgreSQL, revoca UPDATE y DELETE sobre `audit_events` a `app_user` y añade un trigger BEFORE UPDATE OR DELETE que lance error. Añade una columna `seq` bigserial única para detectar huecos.»
   - Aceptación: test que intenta modificar y borrar como app\_user y falla.
2. **T-08.2 Lotes Merkle.** Orden: «Crea el trabajo `audit-anchor` que cada hora toma los eventos con seq mayor que el último anclado, calcula la raíz Merkle (SHA-256, formato RFC 6962), la encadena con la raíz anterior y la guarda en `audit_anchors` con rango de seq.»
3. **T-08.3 Sello de tiempo y envío externo.** Orden: «Pide al motor un token RFC 3161 de la raíz (endpoint nuevo `/tsa/timestamp`). Envía raíz, rango y token por syslog TLS (RFC 5425) al destino `AUDIT_ANCHOR_SYSLOG`, y opcionalmente a S3 con Object Lock (`AUDIT_ANCHOR_S3_*`). Reintenta y alerta si falla.»
4. **T-08.4 Verificador.** Orden: «Crea tools/audit-verify (Python, sin dependencias del servidor) que lea una exportación JSONL de eventos y la lista de anclas, recalcule hashes y raíces, verifique los tokens TSA y produzca un informe con el primer punto de ruptura si lo hay.»
   - Aceptación: tests con exportación íntegra, con un evento alterado, con un evento borrado y con la cadena recalculada sin ancla (debe detectarse).
5. **T-08.5 Exportación firmada.** Orden: «La exportación de auditoría desde el panel de IT incluye eventos, anclas y un manifiesto firmado con el certificado del departamento.»

### Pruebas en CI

- Ciclo completo: generar eventos, anclar con TSA de test, exportar, alterar y verificar que se detecta.

## PD-09 Detalles menores: credenciales iniciales, dependencias y E2E

**Prioridad: baja · Fase 1 (son tareas cortas).** Tres arreglos pequeños que cierran huecos de seguridad y de calidad.

### Credenciales iniciales en el log

**Solución:** sustituir las credenciales escritas en el log por un asistente de primer arranque. El backend genera un token de configuración de un solo uso (vida 1 h), lo escribe en un archivo con permisos 0600 dentro de `secrets/` y no en el log. La primera visita a `/setup` pide ese token y obliga a crear el SuperAdmin con contraseña robusta y segundo factor (TOTP).

1. **T-09.1** Orden: «Elimina cualquier escritura de credenciales en logs. Implementa `/setup` con token de un solo uso leído de `secrets/first-run-token` (0600). Tras crear el SuperAdmin, borra el token y deshabilita `/setup`. Añade TOTP (RFC 6238) obligatorio para SuperAdmin e IT, con códigos de recuperación.»
   - Aceptación: test que busca patrones de contraseña en la salida de logs del primer arranque y no encuentra nada; test de `/setup` ya usado (404).

### Dependencias con `--legacy-peer-deps`

**Solución:** resolver los conflictos de peer dependencies con React 19 en lugar de ocultarlos, y fijar versiones.

1. **T-09.2** Orden: «En frontend-tablet/, ejecuta `npm install` sin `--legacy-peer-deps`, identifica cada paquete que pide React 18, actualízalo a una versión compatible o sustitúyelo, y documenta en el PR los que no tengan alternativa (con `overrides` explícitos y justificados). Usa `npm ci` en CI y Docker. Activa Renovate o Dependabot con agrupación semanal.»
   - Aceptación: `npm ci` sin banderas funciona; README actualizado.

### E2E solo a mano

**Solución:** ejecutar Playwright en cada PR (subconjunto rápido de humo) y la suite completa cada noche, con informe y trazas guardadas.

1. **T-09.3** Orden: «Divide los tests de e2e-tests/ en etiquetas `@smoke` (menos de 5 minutos) y completos. En ci.yml, ejecuta `@smoke` en cada PR levantando el stack con docker compose y `SEED_DEMO=true`. Añade un workflow programado nocturno con la suite completa y la integración con TSA simulada (toxiproxy). Guarda el informe HTML y las trazas como artefactos. Notifica fallos al canal del equipo.»

### Otras mejoras de cierre recomendadas

1. **T-09.4 Observabilidad.** Orden: «Añade logs estructurados JSON (pino) con id de correlación de extremo a extremo (agente → backend → motor), métricas Prometheus (`/metrics` solo en la red interna: documentos por estado, latencia de sellado, errores TSA, cola outbox) y un perfil compose `observability` con Prometheus, Grafana y Loki.»
2. **T-09.5 SBOM y escaneo de imágenes.** Orden: «Genera SBOM CycloneDX de los tres servicios en CI y escanea las imágenes con Trivy, fallando con vulnerabilidades críticas corregibles. Firma las imágenes con cosign.»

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

### Tareas para agentes

1. **T-10.1 Retención configurable.** Orden: «Añade políticas de retención por tenant y tipo documental (`retentionYears`, acción al vencer: purgar o exportar y purgar). Un trabajo diario aplica las políticas, registra en auditoría cada supresión con el hash del documento y nunca borra documentos con bloqueo legal (`legalHold`).»
2. **T-10.2 Información y alternativa.** Orden: «Permite por plantilla mostrar un texto informativo de protección de datos antes de la firma, registrar que se mostró, y ofrecer la opción de firma sin captura biométrica (solo imagen), que se refleja en los metadatos del PDF.»
3. **T-10.3 Derechos de los interesados.** Orden: «Añade en el panel de IT la búsqueda por NHC de todos los documentos de un paciente y la exportación de sus datos (acceso, art. 15), con registro en auditoría.»
4. **T-10.4 Matriz ENS.** Orden: «Redacta docs/ENS\_MATRIZ.md con cada medida del anexo II del RD 311/2022 aplicable a categoría MEDIA, indicando si la cubre el producto (con referencia al código o configuración), el hospital o ambos. Redacta también docs/GUIA\_CONFIGURACION\_SEGURA.md.»
   - Aceptación: revisión por un consultor ENS humano.
5. **T-10.5 Borrador de EIPD.** Orden: «Redacta un borrador de EIPD en docs/EIPD\_BORRADOR.md siguiendo la guía de la AEPD: descripción del tratamiento, flujo de datos, necesidad y proporcionalidad, riesgos y medidas (con referencia a PD-01, PD-07 y PD-08). Marca claramente que lo debe validar el DPD del hospital.»

Nota: este apartado no sustituye el asesoramiento jurídico; la EIPD y la base jurídica las valida el DPD del hospital.

## Objetivos no funcionales

Son objetivos propuestos para un hospital mediano (un servidor, hasta 150 tablets). Deben confirmarse con el primer cliente. Las pruebas de carga (T-00.9 y T-09.6) los convierten en umbrales que hacen fallar la CI nocturna.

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

**T-09.6 Pruebas de carga continuas** · `qa-e2e`. Orden: «Convierte los escenarios de e2e-tests/load/ en un job nocturno con los umbrales de esta tabla como `thresholds` de k6. Publica el informe como artefacto y compara con docs/rendimiento-base.md; abre un issue si alguna métrica empeora más de un 10 %.»

## Criterios de salida

### De cada fase

El orquestador no inicia tareas de una fase hasta que se cumplen todos los criterios de la anterior. Los marcados (H) los confirma una persona en el issue del hito.

| Fase | Criterios para cerrarla |
| --- | --- |
| −1 Preparación | T-00.1 a T-00.9 hechas; ADR-0001 (sobre biométrico), ADR-0002 (TSA) y ADR-0003 (certificado de sello) aceptados (H) |
| 0 Legal y custodia | Ningún código del servidor carga una clave privada biométrica (test en CI); todo PDF sale B-LT y valida con pyHanko; ceremonia de claves H-01 hecha con acta (H); `security-reviewer` sin hallazgos altos abiertos |
| 1 Plataforma segura | Suite completa contra PostgreSQL; test de fuga entre tenants con 0 fallos; restauración de copia probada; agentes con mTLS en preproducción; ningún certificado autofirmado; rendimiento no peor que la línea base en más de un 10 % |
| 2 Producto clínico | E2E HIS de punta a punta; E2E de conflicto offline; el verificador de auditoría detecta alteración, borrado y recadenado; auditoría externa sin hallazgos críticos o altos abiertos (H) |
| 3 Escala y cierre | Objetivos no funcionales cumplidos en la prueba de carga; matriz ENS revisada por consultor (H); EIPD validada por el DPD (H); simulacro de recuperación dentro del RTO |

### De las tareas documentales

Estas tareas no se pueden comprobar con tests, así que su aceptación se concreta aquí:

- **T-01.4 Ceremonia de claves:** lista de pasos numerados ejecutable sin conocimientos previos, roles (custodios, testigo), materiales, plantilla de acta con campos para firma y destino de cada participación.
- **T-04.0 Preguntas para el HIS:** preguntas cerradas sobre producto y versión del HIS, interfaces disponibles, identificador de paciente, entorno de pruebas, formato de retorno y contactos técnicos.
- **T-05.4d Guía GPO/Intune:** comandos `msiexec` exactos con sus propiedades, cómo comprobar la instalación, cómo desinstalar y cómo actualizar.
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

La máquina de estados vive en `backend/src/domain/documentState.ts`: estados, eventos, actores, tabla de transiciones con el evento de auditoría de cada una, `transition()` (con la condición atómica sobre el estado de origen y la auditoría en la misma transacción de la cadena de hash) y `createDocument()` para el estado inicial. Es el único código que escribe `Document.status`; lo vigila `backend/src/__tests__/security/t00-6-document-state.test.ts`, que además recorre la matriz completa de estados × eventos × actores. Las diferencias entre el código y la tabla de arriba las decidió el usuario en el issue #11 y están en el [ADR-0009](adr/0009-maquina-de-estados-estado-real.md) (`aceptada`, 2026-11-28). Inventario y detalle en `docs/historial-tareas/T-00.6.md`.

**Esquema.** Sin migración hasta PD-02 (ADR-0009): Prisma 5.22 no admite `enum` en SQLite (error P1012), así que `Document.status` sigue siendo `String` y el estado se valida en el dominio. Un estado no reconocido en la BD no rompe nada: cualquier transición desde él se rechaza sin tocar la fila.

| Código (valor en BD y API) | Anexo A | Diferencia (ADR-0009) |
| --- | --- | --- |
| `PENDING` | `RECIBIDO`, `PENDIENTE_IDENTIFICACION`, `LISTO_PARA_FIRMA` | No se distinguen hasta T-04.1: un documento sin plantilla también está `PENDING` |
| `PROCESSING` | `EN_FIRMA` | — |
| `COMPLETED` | `FIRMADO`, `SELLANDO`, `SELLADO` y también `RECHAZADO` | Firma y sellado son síncronos; sin TSA se sella sin sello de tiempo (`TSA_UNAVAILABLE`), no hay `PENDIENTE_SELLO_TIEMPO`. Decidido (D8): la negativa del paciente (B4) queda `COMPLETED` con `consentDecision = 'REJECTED'` y se sella; no hay `RECHAZADO` |
| `CANCELLED` | `ANULADO` | Decidido (D11): solo anula IT (panel) y la integración (API v1, solo si está `PENDING`, D4); el profesional no |
| `MARKING_FOR_DELETION`, `EXPIRED` | — | Aceptado (D5): caducidad B6 de los no firmados, en dos pasos auditados (`DOCUMENT_EXPIRING`, `DOCUMENT_EXPIRED`) |
| (marca `filename = '[PURGED].pdf'`) | `PURGADO` | Aceptado, pendiente del DPD (D10): la purga RGPD no cambia el estado y purga también documentos no firmados |

**Transiciones del código que la tabla de arriba no recoge, aceptadas por el ADR-0009:** liberación de un bloqueo abandonado por el sistema (D1, L5) y del bloqueo de otro por IT (D2); cancelación por la integración (D4); creación del documento de revocación (B5) por un profesional o IT (D6); subida desde el panel (D7); firma con la sesión del profesional y el token de la tablet (D9).

**Decidido y pendiente de aplicar: IT no reclama documentos para firma (D3).** Solo doctor y nurse; IT conserva liberar y cancelar. No se ha cambiado todavía porque el panel de IT de la tablet abre los documentos reclamándolos (`frontend-tablet/src/App.tsx`, `useClaimDocument`): hasta que se decida cómo los ve IT sin reclamarlos, la tabla y la ruta de reclamo siguen admitiendo IT.

**Auditoría de las subidas (ADR-0009).** Registra el operador real: `INGESTA-LOCAL` para el agente del PC clínico (marca `req.isLocalAgent` que pone `allowLocalhostOrAuth`), el `operatorId` del token para el panel y `API:<clave>` para la API v1. `INGESTA-LOCAL`, los identificadores que empiezan por `SYSTEM` y los que empiezan por `SUPERADMIN:` están reservados: el alta de profesionales los rechaza. **Carrera en la cancelación por la API v1:** si la ruta vio `PENDING` y una tablet lo reclamó antes de escribir, la respuesta es 409.

Estados de la tabla de arriba que aún no existen y su tarea: `RECIBIDO`/`PENDIENTE_IDENTIFICACION` (T-04.1), `CONFLICTO` (T-07.3a), `SELLANDO` y `PENDIENTE_SELLO_TIEMPO` (T-03.2/T-03.2b y ADR-0002), `ERROR_SELLADO` (T-03.4), `ENTREGADO` (T-04.5).

## Anexo B: contratos de datos y API

Estos contratos son vinculantes: un agente no puede cambiarlos sin un ADR. T-00.8 los convierte en archivos de `docs/contracts/` validados en CI.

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
| `DATABASE_URL_FILE` | backend | Obligatoria | `postgres://…@localhost/dev` | Conexión PostgreSQL con `app_user` |
| `JWT_SECRET_FILE`, `SUPERADMIN_JWT_SECRET_FILE` | backend | Obligatorias | Aleatorias | Firma de sesiones |
| `CRYPTO_SECRET_FILE` | backend | Obligatoria | Aleatoria | Cifrado de datos en reposo del backend |
| `ENGINE_API_KEY_FILE` | backend, motor | Obligatoria, ≥ 32 caracteres | Clave de desarrollo | Autenticación interna backend → motor |
| `PYTHON_ENGINE_URL` | backend | Obligatoria | `http://localhost:8000` | URL interna del motor |
| `PUBLIC_BASE_URL` | backend | Obligatoria | `https://localhost` | URL que usan agentes y tablets |
| `BIOMETRIC_PUBLIC_KEYS_FILE` | backend | Obligatoria | Claves de test | Historial de claves públicas biométricas (PD-01) |
| `PADES_LEVEL` | motor | `B-LT` | `B-T` | Nivel de firma al sellar (PD-03) |
| `TSA_REQUIRED` | backend, motor | `true` | `false` | Bloquea la entrega sin sello de tiempo |
| `TSA_URLS` | motor | Obligatoria, ≥ 2 | TSA de test | TSA principal y de respaldo, en orden |
| `SIGNER_BACKEND` | motor | `pkcs11` o `p12` | `p12` | Origen de la clave de sello |
| `PKCS11_MODULE`, `PKCS11_SLOT`, `PKCS11_PIN_FILE` | motor | Si `pkcs11` | — | Acceso al HSM o token |
| `ENGINE_DEV_CERT` | motor | Debe ser `false`; el motor no arranca con `true` si `NODE_ENV`/`APP_ENV` es producción | `true` | Certificado autofirmado de pruebas |
| `TLS_CERT_FILE`, `TLS_KEY_FILE`, `TLS_CHAIN_FILE` | proxy | Obligatorias | Certificado de la PKI de test | TLS del servidor (PD-06) |
| `AGENT_CA_KEY_FILE`, `AGENT_CA_CERT_FILE` | backend | Obligatorias | PKI de test | CA que firma certificados de agentes (PD-05) |
| `AGENT_KEY_LEGACY_UNTIL` | backend | Fecha o vacío | Vacío | Fin del periodo de transición desde AGENT\_KEY |
| `REDIS_URL` | backend | Solo con HA | Vacío | Adaptador de Socket.io para varias instancias |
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
| `DATABASE_URL_FILE` | No existe: se usa `DATABASE_URL` (SQLite) que lee Prisma. Llega con PD-02. |
| `JWT_SECRET_FILE`, `SUPERADMIN_JWT_SECRET_FILE` | Existen y son obligatorias también en desarrollo. Si coexisten variable y archivo, manda la variable (también en producción). |
| `CRYPTO_SECRET_FILE` | Existe, pero no se exige al arrancar (falla al cifrar). |
| `ENGINE_API_KEY_FILE` (≥ 32) | Existe y es obligatoria en producción; la longitud mínima no se comprueba en el backend. |
| `PYTHON_ENGINE_URL`, `PUBLIC_BASE_URL` | Existen pero son opcionales (defecto `http://localhost:8000`; sin `PUBLIC_BASE_URL` el instalador del agente responde 503 en producción). |
| `LOG_LEVEL` | Existe; defecto `info` (también en desarrollo). |
| `APP_ENV` | No existe: el backend usa `NODE_ENV`; el motor, `ENVIRONMENT`. |
| `TSA_REQUIRED` | No existe: el backend usa `TSA_POLICY=strict\|fallback`. |
| `PADES_LEVEL` | Solo la lee el motor; valores reales `B-B`/`B-T`/`B-LTA` (el Anexo dice `B-LT`). |
| `NTP_SERVERS`, `NTP_MAX_DRIFT_MS` | Existen desde T-03.6 (2026-11-29) con el significado de la tabla; validadas en `config-schema.ts`, en `.env.example` y en `docker-compose.yml`. El motor no las lee: comparte el reloj del host. |
| `BIOMETRIC_PUBLIC_KEYS_FILE`, `TSA_URLS`, `SIGNER_BACKEND`, `PKCS11_*`, `TLS_*_FILE`, `AGENT_CA_*_FILE`, `AGENT_KEY_LEGACY_UNTIL`, `REDIS_URL`, `AUDIT_ANCHOR_*`, `SMTP_URL_FILE`, `METRICS_ENABLED` | No existen todavía. |

Variables que el backend ya lee y esta tabla no recoge (a añadir cuando se decida): `PORT`, `NODE_ENV`, `STANDALONE_MODE`, `IS_DOCKER`, `TRUST_PROXY`, `ALLOWED_ORIGINS`, `VERIFY_BASE_URL`, los límites `*_RATE_LIMIT_*`, `WEBHOOK_ALLOWED_HOSTS`, `WEBHOOK_ALLOW_HTTP`, `SIEM_*`, `CUPS_SERVER`, `RETENTION_YEARS`, `DISPLAY_TIMEZONE`, `LOCK_TIMEOUT_MINUTES`, `DEVICE_TOKEN_TTL`, `PDF_TEXT_*`, `PADES_RENEW_BEFORE_DAYS`, `ADMIN_2FA_REQUIRED`, `BIOMETRIC_SERVER_KEY`, `BIOMETRIC_KEY_GRACE_HOURS`, `BIOMETRIC_KEYS_DIR`, `LICENSE_*`, `AGENT_DOWNLOADS_DIR` y las credenciales iniciales. Todas están declaradas en el esquema.

## Decisiones pendientes y riesgos

Estas decisiones las toma una persona antes de lanzar las tareas afectadas; un agente no debe resolverlas por su cuenta.

| Decisión | Opciones | Recomendación | Bloquea |
| --- | --- | --- | --- |
| Algoritmo del sobre biométrico | RSA-OAEP-4096 / HPKE X25519 | RSA-OAEP por soporte nativo en WebCrypto; HPKE cuando haya librería auditada | T-01.2 |
| Proveedor de TSA cualificada | Prestadores de la lista de confianza (FNMT, Camerfirma, etc.) | Dos proveedores, principal y respaldo | T-03.2 |
| Certificado de sello | .p12 cifrado / token o HSM PKCS#11 | HSM en hospitales grandes; .p12 cifrado como mínimo | T-03.5 |
| CA del TLS | AD CS del hospital / step-ca propia | AD CS si existe | T-06.1 |
| Lenguaje del agente | Node SEA / Go / .NET | Node SEA a corto plazo; Go si pesa el tamaño o el antivirus | T-05.4 |
| Conector HIS inicial | Carpeta / FHIR / HL7 v2 | Según el HIS del primer cliente (T-04.0) | T-04.5 |
| Alta disponibilidad | Un servidor / dos con PostgreSQL replicado | Un servidor con copias y RTO de 4 h en piloto; HA después | T-02.6 |
| Licencia de PyMuPDF (AGPL-3.0) | Licencia comercial de Artifex / sustituir por pypdf, pikepdf y pypdfium2 | Decidir con el informe de T-00.5; un producto comercial cerrado no puede seguir con AGPL sin licencia | Todo el motor PDF |

Cada fila es un ADR, numerado en este orden: ADR-0001 sobre biométrico, ADR-0002 TSA, ADR-0003 certificado de sello, ADR-0004 CA del TLS, ADR-0005 lenguaje del agente, ADR-0006 conector HIS, ADR-0007 alta disponibilidad y ADR-0008 licencia de PyMuPDF. T-00.2 los crea en estado `propuesta`; las tareas que dependen de uno esperan a que una persona lo marque `aceptada`.

### Riesgos principales

- **Migración de datos (PD-02)**: una migración con errores puede romper la cadena de auditoría. Mitigación: `--dry-run`, verificación de hashes y conservar la BD SQLite original en solo lectura.
- **Firmas antiguas sin AAD ni B-LT**: los documentos ya firmados no se pueden mejorar retroactivamente. Mitigación: ampliar a B-LTA lo antes posible lo que haya, mientras los certificados sigan vigentes, y documentar el nivel de cada documento.
- **Dependencia del MDM del hospital (PD-06, PD-07)**: si el hospital no gestiona sus tablets, la confianza TLS y el borrado remoto quedan débiles. Mitigación: exigir MDM como requisito de despliegue.
- **Calidad del código generado por agentes**: código de seguridad que compila pero es incorrecto. Mitigación: revisión humana obligatoria en PD-01, PD-02 (RLS), PD-03 y PD-05, y una auditoría externa de seguridad al cerrar la fase 2.
- **Alcance del plan**: se ha elaborado solo a partir del README. Las tareas de reconocimiento (T-xx.0) pueden cambiar el esfuerzo y el orden.

## Backlog de agentes

Esta tabla es la fuente de `docs/agents/BACKLOG.md`. Las órdenes completas de cada tarea están en las secciones anteriores de este plan.

- **Agente:** el subagente de `.claude/agents/` que ejecuta la tarea. `H` = persona.
- **Depende de:** tareas que deben estar `hecha` (PR fusionado) antes de empezar.
- **Tamaño:** S = menos de 1 sesión de agente; M = 1 o 2 sesiones; L = 3 o más (vigilar puntos de control).
- **Esquema:** Sí = crea migración de base de datos. Solo una tarea con Sí puede estar en curso o en revisión.
- **Revisión:** CI = basta con la CI verde (fusión automática); SR = además `security-reviewer`; H = además una persona fusiona.

### Tareas y agente asignado

98 tareas de agente repartidas entre el orquestador y 9 subagentes. Las tareas de reconocimiento (T-xx.0) solo escriben un informe en `docs/` y no cambian código.

| ID | Tarea | Agente | Depende de | Tamaño | Esquema | Revisión | Fase |
| --- | --- | --- | --- | --- | --- | --- | --- |
| T-00.1 | Bootstrap del equipo de agentes | orquestador | H-00 | M | No | H | −1 |
| T-00.2 | Registro de decisiones (ADR) | docs-compliance | T-00.1 | S | No | H | −1 |
| T-00.3 | PKI de prueba compartida | pdf-pades-python | T-00.1 | M | No | SR | −1 |
| T-00.4 | CI base | devops-infra | T-00.1 | S | No | CI | −1 |
| T-00.5 | Auditoría de licencias | docs-compliance | T-00.1 | S | No | H | −1 |
| T-00.6 | Máquina de estados del documento | backend-node | T-00.1 | M | Sí | SR | −1 |
| T-00.7a | Configuración validada del backend | backend-node | T-00.1 | S | No | CI | −1 |
| T-00.7b | Configuración validada del motor | pdf-pades-python | T-00.1 | S | No | CI | −1 |
| T-00.8 | Contratos (JSON Schema, OpenAPI) | backend-node | T-00.1 | S | No | CI | −1 |
| T-00.9 | Línea base de rendimiento | qa-e2e | T-00.4 | M | No | CI | −1 |
| T-01.0 | Reconocimiento custodia biométrica | pdf-pades-python | T-00.1 | S | No | CI | 0 |
| T-01.1 | Eliminar la clave privada del servidor | backend-node | T-01.0, T-00.7a | S | No | SR + H | 0 |
| T-01.2a | Sobre v2 en la tablet (WebCrypto) | frontend-pwa (Opus) | T-01.0, T-00.8, ADR-0001 | M | No | SR + H | 0 |
| T-01.2b | Validación del sobre v2 en backend | backend-node | T-01.2a | S | No | SR | 0 |
| T-01.3 | Incrustar el sobre bajo el sello | pdf-pades-python | T-01.2b, T-00.3 | M | No | SR | 0 |
| T-01.4 | Herramienta y guía de ceremonia de claves | pdf-pades-python | T-01.0 | M | No | SR + H | 0 |
| T-01.5 | Copias y documentación PD-01 | docs-compliance | T-01.1, T-01.4 | S | No | CI | 0 |
| T-03.0 | Reconocimiento PAdES y TSA | pdf-pades-python | T-00.1 | S | No | CI | 0 |
| T-03.1 | Sellado PAdES-B-LT | pdf-pades-python | T-03.0, T-00.3, T-00.7b | M | No | SR | 0 |
| T-03.2a | Señal de TSA no disponible en el motor | pdf-pades-python | T-03.1 | S | No | CI | 0 |
| T-03.2b | Estado pendiente de sello y reintentos | backend-node | T-03.2a, T-00.6 | M | Sí | SR | 0 |
| T-03.2c | Aviso de sello pendiente en la tablet | frontend-pwa | T-03.2b | S | No | CI | 0 |
| T-03.3a | Endpoint de ampliación LTA | pdf-pades-python | T-03.1 | M | No | SR | 0 |
| T-03.3b | Trabajo diario de ampliación LTA | backend-node | T-03.3a | M | Sí | SR | 0 |
| T-03.4 | Autovalidación tras sellar | pdf-pades-python | T-03.1 | S | No | SR | 0 |
| T-03.5 | Firma con HSM o PKCS#11 | pdf-pades-python | T-03.1, ADR-0003 | M | No | SR + H | 0 |
| T-03.6 | Control de reloj NTP | devops-infra | T-00.4 | S | No | CI | 0 |
| T-10.5 | Borrador de EIPD | docs-compliance | T-01.0 | M | No | H | 0 |
| T-02.0 | Reconocimiento del esquema | db-postgres | T-00.1 | S | No | CI | 1 |
| T-02.1a | Servicio PostgreSQL en compose | devops-infra | T-02.0 | S | No | CI | 1 |
| T-02.1b | Esquema y migración base PostgreSQL | db-postgres | T-02.1a | L | Sí | SR | 1 |
| T-02.1c | Adaptar consultas a PostgreSQL | backend-node | T-02.1b | M | No | CI | 1 |
| T-02.2 | Tests contra PostgreSQL | qa-e2e | T-02.1c | M | No | CI | 1 |
| T-02.3a | Row-Level Security y roles | db-postgres | T-02.2 | M | Sí | SR + H | 1 |
| T-02.3b | Contexto de tenant en el backend | backend-node (Opus) | T-02.3a | M | No | SR + H | 1 |
| T-02.3c | Test de fuga entre tenants | qa-e2e | T-02.3b | M | No | SR | 1 |
| T-02.4 | Migración de datos SQLite → PostgreSQL | db-postgres | T-02.3a | M | No | SR + H | 1 |
| T-02.5 | Copias con pgBackRest y prueba de restauración | devops-infra | T-02.1a | M | No | SR | 1 |
| T-05.0 | Reconocimiento del agente Windows | windows-agent | T-00.1 | S | No | CI | 1 |
| T-05.1 | CA de agentes y registro | backend-node (Opus) | T-05.0, T-02.3b, T-00.3 | L | Sí | SR + H | 1 |
| T-05.2a | mTLS en nginx | devops-infra | T-05.1, T-06.1 | S | No | SR | 1 |
| T-05.2b | Identidad por certificado en backend | backend-node | T-05.2a | M | No | SR | 1 |
| T-05.3a | Subida robusta en el agente | windows-agent | T-05.0 | M | No | CI | 1 |
| T-05.3b | Rechazo de duplicados | backend-node | T-05.2b | S | Sí | CI | 1 |
| T-05.4a | Ejecutable único y servicio Windows | windows-agent | T-05.3a | M | No | CI | 1 |
| T-05.4b | MSI e impresora virtual | windows-agent | T-05.4a | L | No | H | 1 |
| T-05.4c | Compilación y firma en runner Windows | devops-infra | T-05.4b, H-07 | S | No | H | 1 |
| T-05.4d | Guía de despliegue GPO e Intune | docs-compliance | T-05.4b | S | No | H | 1 |
| T-05.5a | Manifiesto de actualización firmado | backend-node | T-05.2b | S | No | SR | 1 |
| T-05.5b | Actualizador del agente | windows-agent | T-05.5a, T-05.4a | M | No | SR | 1 |
| T-05.6 | Panel de agentes | frontend-pwa | T-05.1 | M | No | CI | 1 |
| T-06.1 | Certificados TLS configurables | devops-infra | T-00.4 | S | No | CI | 1 |
| T-06.2 | Perfil ACME con step-ca | devops-infra | T-06.1, ADR-0004 | M | No | SR | 1 |
| T-06.3 | Endurecimiento TLS | devops-infra | T-06.1 | S | No | SR | 1 |
| T-06.4 | Guía MDM de tablets | docs-compliance | T-06.2 | S | No | H | 1 |
| T-06.5 | Alertas de caducidad de certificados | backend-node | T-06.1, T-00.7a | S | No | CI | 1 |
| T-09.1a | Asistente de primer arranque y TOTP (backend) | backend-node | T-02.3b | M | Sí | SR + H | 1 |
| T-09.1b | Pantallas de primer arranque y TOTP | frontend-pwa | T-09.1a | M | No | SR | 1 |
| T-09.2 | Dependencias sin `--legacy-peer-deps` | frontend-pwa | T-00.4 | M | No | CI | 1 |
| T-09.3 | E2E en cada PR y suite nocturna | qa-e2e | T-00.4 | M | No | CI | 1 |
| T-09.4a | Logs estructurados, correlación y métricas | backend-node | T-00.7a | M | No | CI | 1 |
| T-09.4b | Stack de observabilidad y alertas | devops-infra | T-09.4a | M | No | CI | 1 |
| T-09.5 | SBOM, escaneo Trivy y firma de imágenes | devops-infra | T-00.4 | S | No | CI | 1 |
| T-04.0 | Plantilla de preguntas para el HIS | docs-compliance | T-00.1 | S | No | H | 2 |
| T-04.1 | Modelo de datos de paciente y episodio | db-postgres | T-02.3a, H-04 | M | Sí | SR | 2 |
| T-04.2a | Estrategias de identificación | backend-node | T-04.1 | M | No | CI | 2 |
| T-04.2b | Lectura QR y DataMatrix | pdf-pades-python | T-04.1 | S | No | CI | 2 |
| T-04.3 | API de entrada para el HIS | backend-node | T-04.2a | M | No | SR | 2 |
| T-04.4 | Confirmación de paciente en la tablet | frontend-pwa | T-04.1 | M | No | CI | 2 |
| T-04.5a | Outbox y trabajador de entrega | backend-node | T-04.1 | M | Sí | SR | 2 |
| T-04.5b | Conector de carpeta | backend-node | T-04.5a | S | No | CI | 2 |
| T-04.5c | Conector FHIR | backend-node | T-04.5a, ADR-0006 | M | No | SR | 2 |
| T-04.5d | Conector HL7 v2 MDM | backend-node | T-04.5a, ADR-0006 | M | No | SR | 2 |
| T-04.5e | Panel de bandeja de salida | frontend-pwa | T-04.5a | S | No | CI | 2 |
| T-04.6 | Informe de conciliación | backend-node | T-04.5b | S | No | CI | 2 |
| T-07.0 | Reconocimiento del modo offline | frontend-pwa | T-00.1 | S | No | CI | 2 |
| T-07.1 | Almacén cifrado en la tablet | frontend-pwa (Opus) | T-07.0, T-01.2a | L | No | SR + H | 2 |
| T-07.2a | Límites offline por departamento | backend-node | T-02.3b | S | Sí | CI | 2 |
| T-07.2b | Purga y límites en la PWA | frontend-pwa | T-07.2a, T-07.1 | M | No | CI | 2 |
| T-07.3a | Sincronización con conflictos (backend) | backend-node | T-00.6, T-02.3b | M | Sí | SR | 2 |
| T-07.3b | Conflictos en la PWA | frontend-pwa | T-07.3a | M | No | CI | 2 |
| T-07.4 | Desfase de reloj de la tablet | frontend-pwa | T-07.3b | S | No | CI | 2 |
| T-07.5a | Registro y revocación de tablets | backend-node | T-02.3b | M | Sí | SR | 2 |
| T-07.5b | Borrado local al revocar | frontend-pwa | T-07.5a, T-07.1 | S | No | SR | 2 |
| T-08.1 | Auditoría de solo anexión | db-postgres | T-02.3a | S | Sí | SR | 2 |
| T-08.2 | Lotes Merkle de auditoría | backend-node | T-08.1 | M | Sí | SR | 2 |
| T-08.3a | Endpoint de sello de tiempo en el motor | pdf-pades-python | T-03.1 | S | No | CI | 2 |
| T-08.3b | Envío de anclas a syslog y S3 | backend-node | T-08.2, T-08.3a | M | No | SR | 2 |
| T-08.4 | Verificador independiente de auditoría | pdf-pades-python | T-08.2 | M | No | SR | 2 |
| T-08.5 | Exportación de auditoría firmada | backend-node | T-08.3b | S | No | SR | 2 |
| T-09.6 | Pruebas de carga continuas | qa-e2e | T-00.9, T-09.3 | M | No | CI | 2 |
| T-02.6 | Escalado horizontal con Redis | backend-node | T-02.3b | M | No | SR | 3 |
| T-10.1 | Retención configurable | backend-node | T-02.3b | M | Sí | SR + H | 3 |
| T-10.2a | Texto informativo y firma sin biometría (backend) | backend-node | T-04.1 | S | Sí | CI | 3 |
| T-10.2b | Texto informativo y firma sin biometría (tablet) | frontend-pwa | T-10.2a | S | No | CI | 3 |
| T-10.3a | API de derecho de acceso | backend-node | T-04.1 | S | No | SR | 3 |
| T-10.3b | Búsqueda y exportación en el panel de IT | frontend-pwa | T-10.3a | S | No | CI | 3 |
| T-10.4 | Matriz ENS y guía de configuración segura | docs-compliance | Fase 2 cerrada | L | No | H | 3 |

### Tareas humanas

Los agentes no pueden hacer estas tareas. Mientras una esté abierta, las tareas que dependen de ella quedan `bloqueada` y el orquestador sigue con otras.

| ID | Tarea | Cuándo | Desbloquea |
| --- | --- | --- | --- |
| H-00 | Arranque: exportar el plan, preparar la máquina, etiquetas, protección de `main`, lanzar el orquestador | Al principio | T-00.1 |
| H-01 | Ceremonia de claves biométricas con dos custodios y un testigo | Tras T-01.4 | Cierre de fase 0 |
| H-02 | Contratar dos TSA cualificadas y obtener el certificado de sello (o HSM) | Durante la fase −1 | Preproducción de fase 0 |
| H-03 | Aceptar o rechazar ADR-0001 a ADR-0008 | Tras T-00.2 | Tareas que dependen de cada ADR |
| H-04 | Descubrimiento del HIS con IT del hospital (respuestas a T-04.0) | Durante la fase 1 | T-04.1 |
| H-05 | Configurar el MDM, distribuir la CA a las tablets y probar la guía T-06.4 | Tras T-06.4 | Cierre de fase 1 |
| H-06 | Contratar y supervisar la auditoría externa de seguridad | Final de fase 2 | Cierre de fase 2 |
| H-07 | Certificado de firma de código para el MSI y secretos en GitHub | Antes de T-05.4c | T-05.4c |
| H-08 | Validación de la EIPD por el DPD y revisión ENS por un consultor | Fase 3 | Cierre de fase 3 |
| H-09 | Revisión diaria: issues `necesita-humano` y PR con revisión H | Continua | Todo lo que espera a una persona |
