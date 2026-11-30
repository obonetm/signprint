# ClinicSign — Plan de remediación y robustez

Versión del 2026-11-30 · @Oriol · contrastada con el código de `main`

Para pasar de un MVP sólido a un producto hospitalario hay que cerrar 10 puntos débiles (PD-01 a PD-10) en 4 fases,
precedidas de una fase −1 de preparación. Las fases −1 y 0 están cerradas; la 1 está casi cerrada y la 2 en curso.

## Cómo usar este plan

- Es la fuente de verdad del estado de cada tarea. Las reglas de trabajo (ramas, PR, definición de hecho, prohibiciones)
  están en `AGENTS.md`; las decisiones, en `docs/adr/`.
- **Tareas cerradas:** una línea con el resultado. El detalle está en el código, en los ADR y en el historial de git.
- **Tareas abiertas:** la orden (qué hay que hacer), lo que ya existe y lo que falta. Las notas «Desfase» explican dónde
  la orden original no encaja con el código, y mandan sobre la orden.
- **Estados:** *Hecha*, *Parcial* (hay una base y falta lo que se indica), *Pendiente*, *Aplazada* (fuera de las fases
  actuales por decisión), *Descartada* (no se hará) y *Retirada* (se hizo y se quitó porque dejó de hacer falta).
- **Revisión:** CI = basta con la CI; SR = además revisión de seguridad; H = además revisión humana antes de fusionar.
- Al cerrar una tarea, su estado se actualiza aquí en pocas líneas.

## Estado general (2026-11-30)

| Bloque | Fase | Situación | Lo que falta |
| --- | --- | --- | --- |
| Preparación | −1 | Cerrada | Prueba de carga sostenida de 1 h (T-00.9) |
| PD-01 Custodia biométrica | 0 | Cerrado | Sustituir el Shamir propio por una librería auditada |
| PD-03 Valor legal (TSA, PAdES) | 0 | Cerrado (con T-03.7, ADR-0017) | CRL precargadas para instalaciones sin OCSP |
| PD-02 PostgreSQL y RLS | 1 | Cerrado | — |
| PD-05 Agente Windows | 1 | Escrito, sin probar en Windows real | Probar MSI, WinSW, `pkg` y bioPDF; usar el certificado en el agente; fecha de `AGENT_KEY_LEGACY_UNTIL` |
| PD-06 TLS y PKI | 1 | Casi cerrado | Correo SMTP de caducidad (pendiente de decisión); probar en Docker |
| PD-09 Detalles menores | 1 | Cerrado para el piloto | Observabilidad y SBOM aplazados |
| PD-07 Modo offline | 2 | En curso | Límites de la cola, conflictos completos, desfase de reloj |
| PD-08 Auditoría anclada | 2 | Por empezar | Todo salvo la cadena por departamento y el SIEM sin TLS |
| PD-04 Identificación del paciente | 2 | Bases parciales, fuera del piloto | Integración con el HIS aplazada |
| PD-10 RGPD y ENS | 0 a 3 | En curso | Retención por tipo, firma sin biometría, matriz ENS |

## Alcance del piloto (decisión del 2026-11-29)

| Bloque | Alcance |
| --- | --- |
| PD-01, PD-02, PD-03 | Cerrados |
| PD-04 | **Fuera del piloto**: sin integración con el HIS (ver abajo); sigue como está |
| PD-05, PD-06, PD-07, PD-08, PD-09, PD-10 | **Piloto**: todas sus tareas pendientes y parciales, salvo las aplazadas |

Aplazadas fuera del piloto (decisión del 2026-11-30): T-06.2 (step-ca), T-09.4 (observabilidad) y T-09.5 (SBOM).
Si hay que recortar más, se decide aquí antes de empezar (candidatas: T-05.5 y T-08.2).

### Decisión sobre el HIS (2026-11-29)

Decidida por el responsable del producto (sustituye al ADR-0006, retirado; el número no se reutiliza).

1. **De momento no se ofrece integración con el HIS a ningún cliente**, así que no se construye ningún conector.
2. **Cuando un cliente lo necesite:** primero la bandeja de salida (outbox) genérica, que generaliza la cola de webhooks
   actual, y el conector de carpeta; después FHIR o HL7 v2 según el HIS de ese cliente.
3. La entrada para integraciones sigue siendo la API v1 actual (`POST /api/v1/documents` con clave Bearer por
   departamento, OpenAPI y SDK).

## Hoja de ruta por fases

Una fase empieza cuando se cumple el hito de la anterior; PD-10 avanza en paralelo. No se fijan fechas.

| Fase | Contenido | Hito de salida | Estado |
| --- | --- | --- | --- |
| −1 Preparación | T-00.x | PKI de prueba, CI, contratos, configuración validada y ADR | Cerrada |
| 0 Legal y custodia | PD-01, PD-03 | Firmas con valor legal, biometría custodiada | Cerrada |
| 1 Plataforma segura | PD-02, PD-05, PD-06, PD-09 | Listo para piloto con pacientes reales | Falta probar PD-05 y PD-06 en Windows y Docker |
| 2 Producto clínico | PD-04 (solo identificación), PD-07, PD-08 | Auditoría externa de seguridad superada | En curso |
| 3 Escala y cierre | Alta disponibilidad, ENS y EIPD validadas | Producción general | Por empezar |
| Futuro | Integración con el HIS (PD-04) | Cuando un cliente lo necesite | Aplazado |

Dependencias que siguen vigentes: PD-03 (TSA) antes de PD-08, porque el anclaje usa la misma TSA; PD-06 antes de PD-05 y
PD-07, porque agentes y tablets confían en la CA interna.

## Tareas cerradas

### Fase −1 Preparación

| ID | Tarea | Estado | Resultado |
| --- | --- | --- | --- |
| T-00.2 | Registro de decisiones | Hecha | `docs/adr/` con plantilla MADR e índice |
| T-00.3 | PKI de prueba compartida | Hecha | `tests/pki/`: generador, TSA y OCSP de prueba en proceso, fixtures de pytest y `backend/src/__tests__/test-pki.ts` |
| T-00.4 | CI base | Hecha | Jobs por paquete con caché y filtro por archivos cambiados (`scripts/ci-changes.sh`), ejecución semanal completa y ruleset «Proteger main» con los checks obligatorios |
| T-00.5 | Auditoría de licencias | Hecha | `docs/LICENCIAS.md`, `scripts/check-licenses.sh` y job `licenses` |
| T-00.6 | Máquina de estados del documento | Hecha | `backend/src/domain/documentState.ts` (ADR-0009), enum `DocumentStatus` en PostgreSQL; ver Anexo A |
| T-00.7a | Configuración validada del backend | Hecha | zod en `backend/src/config-schema.ts`; `.env.example` con `npm run gen:env-example` |
| T-00.7b | Configuración validada del motor | Hecha | pydantic-settings en `python-pdf-engine/settings.py` |
| T-00.8 | Contratos | Hecha | `docs/contracts/` validado en jest |
| T-00.9 | Línea base de rendimiento | Parcial | `e2e-tests/load/` y `docs/rendimiento-base.md`. **Falta:** la prueba sostenida de 1 h y repetir la línea base con PostgreSQL |

### PD-01 Custodia de la clave privada biométrica (fase 0)

La clave privada que descifra las biometrías no existe en el servidor: la generan y custodian fuera de línea tres
custodios (Shamir 2 de 3) con `tools/biometric-escrow`, y el servidor solo guarda las claves públicas por departamento.

| ID | Tarea | Estado | Resultado |
| --- | --- | --- | --- |
| T-01.0 | Reconocimiento | Hecha | — |
| T-01.1 | Eliminar la privada del servidor | Hecha | Sin generación, carga ni descifrado en el servidor; no arranca si encuentra `biometric_private.pem`. Las públicas siguen en la BD por departamento (no un Docker secret) |
| T-01.2 | Sobre v2 con AAD | Hecha | Sobre v2 actual con `alg` (ADR-0001); claves de 4096 bits; el backend exige `keyId` y rechaza otro `alg` |
| T-01.3 | Sobre bajo el sello | Hecha | Adjuntos con `/AFRelationship /Data`; `POST /api/pdf/verify-attachments` |
| T-01.4 | Ceremonia de claves | Hecha | `rotate`, `verify-rotation`, `migrate-server-key` y `docs/CEREMONIA_CLAVES.md`. **Pendiente aparte:** sustituir el Shamir propio por una librería auditada (decisión del 2026-11-29) |
| T-01.5 | Copias y documentación | Hecha | Copias, README, guía de IT e instalador sin clave privada |

### PD-03 Valor legal a largo plazo (fase 0)

Todo documento sale como PAdES-B-LT con sello de tiempo de una TSA (principal y respaldo) y se amplía a B-LTA antes de
que caduque el certificado de la TSA. Las TSA se configuran en la pantalla «Sello de tiempo» de SuperAdmin (ADR-0017) o,
como alternativa, con variables de entorno.

| ID | Tarea | Estado | Resultado |
| --- | --- | --- | --- |
| T-03.0 | Reconocimiento | Hecha | — |
| T-03.1 | Sellado B-LT | Hecha | `PADES_LEVEL=B-LT` por defecto, revocación obligatoria con red. **Falta:** CRL precargadas para instalaciones sin OCSP |
| T-03.2 | TSA obligatoria con cola | Hecha | TSA principal y de respaldo; con TSA configurada y caída, `PENDING_TIMESTAMP` (ADR-0010) con reintentos de 1 min a 1 h y aviso a los 30 min; `TSA_POLICY=strict` por defecto. Sin ninguna TSA configurada, ver T-03.7 |
| T-03.3 | Ampliación LTA | Hecha | El backend amplía B-LT y B-LTA y conserva cada versión (`<nombre>.vN.pdf`) |
| T-03.4 | Autovalidación | Hecha | pyHanko tras sellar; si falla, `SEAL_ERROR` y reintento por IT (`POST /api/documents/:id/retry-seal`) |
| T-03.5 | HSM o PKCS#11 | Descartada | Basta el `.p12` cifrado (ADR-0003 modificado) |
| T-03.6 | Control de reloj | Hecha | `clock.service.ts` (SNTP), `/api/health` y `verify-containers.sh`; la deriva degrada la salud |
| T-03.7 | TSA configurable desde la pantalla | Hecha | ADR-0017: SuperAdmin configura las TSA (URL, autenticación básica, token o certificado de cliente, y raíces confirmadas con «Probar conexión») en la pantalla «Sello de tiempo»; se guardan cifradas (`InstallationSetting`, migración 0008) y van al motor en cada sellado. Sin ninguna TSA configurada se sella con aviso y se añade un sello posterior (`Document.lateTimestampPending`) |

### PD-02 PostgreSQL y aislamiento multi-tenant (fase 1)

| ID | Tarea | Estado | Resultado |
| --- | --- | --- | --- |
| T-02.0 | Reconocimiento del esquema | Hecha | — |
| T-02.1 | Proveedor PostgreSQL | Hecha | PostgreSQL 16 sin puertos ni capacidades, `uuid`, `timestamptz`, `jsonb` (migración 0004) y modo standalone retirado |
| T-02.2 | Tests contra PostgreSQL | Hecha | Una BD por archivo de test copiada de una plantilla (`TEST_DATABASE_URL`) |
| T-02.3 | Row-Level Security | Hecha | ADR-0011: RLS forzada, roles sin `BYPASSRLS`, contexto por consulta (`runAsTenant`, `runAsSystem`); cron y trabajadores departamento a departamento; test de fuga generado desde el router |
| T-02.4 | Migración de datos | Retirada | No había ninguna instalación con datos que migrar |
| T-02.5 | Copias y restauración | Hecha | `backup.sh` con `pg_dump` cifrado, `restore-test.sh` y PITR con pgBackRest (T-02.5b, ADR-0012); job semanal en la CI |
| T-02.6 | Escalado horizontal | Hecha | `REDIS_URL` opcional y perfil `ha`: el backend queda listo para varias réplicas (requisitos en la guía de IT §5); desplegarlas es otra tarea |

### PD-09 Detalles menores (fase 1)

| ID | Tarea | Estado | Resultado |
| --- | --- | --- | --- |
| T-09.1 | Credenciales iniciales fuera del log | Hecha | `/setup` con token de un solo uso (`secrets/first_run_token`, 1 h). El TOTP sigue obligatorio solo con `ADMIN_2FA_REQUIRED=true` (decisión del 2026-11-30). **Falta:** probar el primer arranque en Docker |
| T-09.2 | Dependencias sin `--legacy-peer-deps` | Hecha | `npm ci` sin banderas y Dependabot semanal |
| T-09.3 | E2E en cada PR y suite nocturna | Hecha | `.github/workflows/e2e.yml`: humo (`@smoke`) en las PR que tocan backend, tablet o motor, y suite completa de lunes a viernes por la noche y a mano. La TSA simulada no entra en el nocturno |
| T-09.4 | Observabilidad | Aplazada | Hay logs JSON con pino y `X-Request-Id`. Falta propagar el id al motor y al agente, `/metrics` y el perfil `observability` |
| T-09.5 | SBOM y escaneo de imágenes | Aplazada | — |

## Tareas abiertas

### PD-05 Agente Windows: identidad por equipo y servicio gestionado (fase 1)

Cada PC tiene su propia identidad revocable (certificado de cliente mTLS), una impresora virtual que guarda sin
preguntar (bioPDF con licencia de cada hospital, ADR-0015) y el agente como servicio de Windows (Node con `@yao-pkg/pkg`,
WinSW y MSI, ADR-0005).

| ID | Tarea | Estado | Depende de | Revisión |
| --- | --- | --- | --- | --- |
| T-05.0 | Reconocimiento | Hecha | — | CI |
| T-05.1 | CA de agentes y registro | Parcial | T-05.0, T-02.3 | SR + H |
| T-05.2 | mTLS en el proxy e identidad por certificado | Parcial | T-05.1, T-06.1 | SR |
| T-05.3 | Subida robusta y rechazo de duplicados | Hecha | T-05.0 | CI |
| T-05.4 | Ejecutable, servicio, MSI, impresora y guía | Parcial | T-05.3 | H |
| T-05.5 | Actualización firmada | Parcial | T-05.2, T-05.4 | SR |
| T-05.6 | Panel de agentes | Hecha | T-05.1 | CI |

- **T-05.1 CA de agentes y registro.** Hecho: `agent-ca.service.ts`, `POST /api/v1/agents/enrollment-codes` (IT; código
  de 15 min y un solo uso) y `POST /api/v1/agents/enroll` (CSR → certificado de 1 año con tenant y agente en el SAN),
  modelos `Agent` y `AgentEnrollmentCode` con RLS, revocación en `/api/settings/agents`. La CA (EC P-384, 10 años, nunca
  se regenera) la crea `setup-install.sh` y es independiente de la CA del TLS. **Falta:** verificar los scripts,
  `docker compose up`, `verify-containers.sh` y jest con PostgreSQL.
- **T-05.2 mTLS.** Hecho: `ssl_verify_client optional` a nivel de servidor (nginx no lo admite en un `location`); solo
  `/api/v1/agents/upload` y `/manifest` exigen certificado. El backend vuelve a validar CA, vigencia, SAN y revocación, e
  ignora `X-Tenant-Id`. Retirada progresiva de la clave compartida con `AGENT_KEY_LEGACY_UNTIL`. **Falta:** que el agente
  use el certificado (T-05.4), una fecha real para `AGENT_KEY_LEGACY_UNTIL` y probar `nginx -t` y el conjunto en Docker.
- **T-05.3 Subida robusta.** Hecha: tamaño estable, `%PDF-`, `MAX_PDF_BYTES`, SHA-256, `Idempotency-Key`, cola
  persistente y rechazo con 409 del mismo PDF del mismo agente dentro de `UPLOAD_DUPLICATE_WINDOW_MINUTES` (una ventana,
  no para siempre, para poder reimprimir formularios en blanco).
- **T-05.4 Empaquetado como servicio.** Hecho y probado en un Windows de desarrollo: identidad del agente
  (`windows-agent.exe --enroll <código>`, clave cifrada con DPAPI de máquina y ACL, ADR-0014), servicio WinSW
  (`installer/ClinicSignAgent.xml`), MSI con WiX v4 (`installer/Product.wxs`, `configure.ps1`), configuración de bioPDF
  (`--configure-printer`), workflow `windows-agent-msi.yml` y `docs/GUIA_DESPLIEGUE_AGENTE.md`. La carpeta de impresión
  es única: el departamento lo fija el certificado. **Falta verificar:** compilar el MSI, WinSW real con la cuenta
  virtual, el ejecutable `pkg`, el job de Actions, GPO/Intune y bioPDF instalado (nombre de la impresora y `global.ini`
  de la cola nueva). **Falta configurar:** `WINSW_SHA256`, `UPDATE_PUBLIC_KEY_PEM` y la firma de código (H-07).
- **T-05.5 Actualización firmada.** Hecho: `GET /api/v1/agents/manifest` (mTLS) publica un manifiesto firmado con Ed25519
  fuera del servidor (`windows-agent/tools/sign-manifest.js`), y `updater.js` lo comprueba cada 6 h, solo sube de versión,
  verifica tamaño y SHA-256 y respeta `UPDATE_BLOCKED_HOURS` salvo en las críticas. **Falta verificar:** el manifiesto con
  BD en Docker y el ciclo completo con WinSW y el ejecutable `pkg`.
- **T-05.6 Panel de agentes.** Hecha: `AgentsPanel.tsx` con estado, última conexión, versión, código de registro y
  revocación; alerta tras 24 h sin conectar en horario laboral.

Pruebas en CI que faltan: build del ejecutable en un runner Windows en cada cambio del agente.

### PD-06 TLS con PKI interna y confianza en tablets (fase 1)

Certificado emitido por la CA del hospital (AD CS si existe; si no, step-ca: ADR-0004), distribuido a tablets y PC
por su MDM; nunca un autofirmado en producción.

| ID | Tarea | Estado | Depende de | Revisión |
| --- | --- | --- | --- | --- |
| T-06.1 | Certificados como Docker secrets | Hecha | T-00.4 | CI |
| T-06.2 | Perfil ACME con step-ca | Aplazada | T-06.1, ADR-0004 | SR |
| T-06.3 | Endurecimiento TLS | Hecha | T-06.1 | SR |
| T-06.4 | Guía MDM de tablets | Hecha | T-06.1 | H |
| T-06.5 | Alertas de caducidad | Parcial | T-06.1 | CI |

- **T-06.1.** Hecha: secretos `tls_cert` (con la cadena) y `tls_key`, autofirmado solo con
  `setup-install.sh --dev-selfsigned`, estado del TLS en `/api/health/details`. Falta probarla en Docker.
- **T-06.2.** Aplazada: para el piloto se usa el certificado de la CA del hospital.
- **T-06.3.** Hecha: perfil intermediate de Mozilla sin DHE, HSTS de un año sin preload, OCSP stapling y prueba con
  `openssl s_client` en `verify-containers.sh`. Falta probarla en Docker.
- **T-06.4.** Hecha: `docs/GUIA_MDM_TABLETS.md`. La valida IT en tablets reales (H-05).
- **T-06.5 Alertas de caducidad.** Hecho: el cron diario avisa en el log a 30 días y da error a 7 (TLS, CA de agentes y
  sello por departamento) y el panel de IT muestra el aviso (`ServerCertificatesBanner`). **Falta:** el correo SMTP a IT,
  pendiente de decisión (no hay servicio de correo; exigiría una dependencia nueva).

Pruebas en CI que faltan: E2E con un certificado de una CA de test en la que confía el navegador, comprobando el
registro del service worker.

### PD-07 Modo offline seguro (fase 2)

El modo offline solo encola firmas (no se descargan documentos). Cada firma pendiente se sella para el servidor, que es
el único que puede abrirla, y lleva dentro la sesión del profesional con una ventana de 12 h (ADR-0016). El servidor
nunca acepta una firma sobre un documento anulado o modificado.

| ID | Tarea | Estado | Depende de | Revisión |
| --- | --- | --- | --- | --- |
| T-07.0 | Reconocimiento | Pendiente | — | CI |
| T-07.1 | Cola sellada para el servidor | Hecha | T-01.2 | SR + H |
| T-07.2 | Límites de la cola | Pendiente | T-07.1 | CI |
| T-07.3 | Sincronización con conflictos | Parcial | T-00.6 | SR |
| T-07.4 | Desfase de reloj de la tablet | Pendiente | T-07.3 | CI |
| T-07.5 | Revocación de dispositivo | Hecha | T-02.3 | SR |

- **T-07.0 Reconocimiento.** Pendiente. Orden: documentar qué guarda Dexie (tablas y campos), qué cifra, cuándo borra y
  cómo sincroniza la cola (orden, reintentos, conflictos). Lo esencial ya se sabe: en local solo está la cola de firmas
  sellada.
- **T-07.1 Cola sellada.** Hecha según el ADR-0016: `frontend-tablet/src/lib/offline-queue.ts` (AES-256-GCM + RSA-OAEP-256
  con la clave pública de la cola), secreto `offline_queue_key`, `GET /api/documents/offline-key` y
  `POST /api/documents/:id/sign-sealed`. Cerrar sesión ya no borra las firmas selladas. Falta probarla en tablets reales
  y en Docker.
- **T-07.2 Límites de la cola.** Pendiente. Orden: configuración por departamento con el número máximo de firmas
  pendientes y las horas máximas sin sincronizar; la tablet bloquea la firma sin conexión al superarlos y purga lo
  caducado al iniciar y cada 15 min. Migración nueva.
- **T-07.3 Sincronización con conflictos.** Parcial. Hecho: se envía `version`, el servidor responde 409, el service
  worker pasa los 4xx a conflictos e idempotencia por id de firma (`Document.offlineSignatureId`, un reenvío responde
  200 `alreadyApplied`). Orden de lo que falta: enviar `documentSha256`, `deviceTime` y `clockSkewMs`; el backend acepta
  solo si el documento es firmable y coinciden versión y hash; si no, estado `CONFLICTO` (exige ADR: Anexo A) con
  motivo, aviso en la tablet y auditoría. Aceptación: tests de documento anulado, reemplazado, firma duplicada y desfase
  excesivo.
- **T-07.4 Desfase de reloj.** Pendiente. Orden: en cada conexión la tablet mide el desfase con la cabecera `Date` del
  servidor (o `GET /api/time`) y lo guarda; si supera 5 minutos, desactiva la firma sin conexión y lo muestra.
- **T-07.5 Revocación.** Hecha: con un 403 `DEVICE_BLOCKED` la tablet borra la cola, la caché y el emparejamiento
  (`lib/device-blocked.ts`). Falta probarla en tablets reales.

Pruebas en CI que faltan: E2E con la red cortada (firmar sin conexión, anular en el servidor, reconectar y ver el
conflicto).

### PD-08 Auditoría encadenada anclada externamente (fase 2)

La cabeza de la cadena de auditoría de cada departamento (`AuditLog`, `chainSeq`) se sella periódicamente con la TSA y se
copia a un almacén de solo anexión fuera del servidor, para que nadie con escritura en la BD pueda recalcular la cadena
sin que se note.

| ID | Tarea | Estado | Depende de | Revisión |
| --- | --- | --- | --- | --- |
| T-08.1 | Solo anexión | Pendiente | T-02.3 | SR |
| T-08.2 | Lotes Merkle | Pendiente | T-08.1 | SR |
| T-08.3 | Sello de tiempo y envío externo | Parcial | T-08.2, T-03.1 | SR |
| T-08.4 | Verificador independiente | Pendiente | T-08.2 | SR |
| T-08.5 | Exportación firmada | Parcial | T-08.3 | SR |

- **T-08.1 Solo anexión.** Orden: migración que revoca `UPDATE` y `DELETE` sobre `AuditLog` a `app_user` y añade un
  trigger `BEFORE UPDATE OR DELETE` que lanza error. Aceptación: test que intenta modificar y borrar como `app_user` y
  falla.
- **T-08.2 Lotes Merkle.** Orden: trabajo `audit-anchor` que cada hora toma, por departamento, los eventos con `chainSeq`
  mayor que el último anclado, calcula la raíz Merkle (SHA-256, RFC 6962), la encadena con la anterior y la guarda en
  `audit_anchors` con su rango. Una raíz por departamento (decidido). Hoy la guía de IT pide anotar la cabeza a mano.
- **T-08.3 Sello y envío externo.** Hecho: syslog RFC 5424 al SIEM por UDP o TCP sin TLS (`siem.service.ts`) y el motor
  ya sabe pedir sellos (`build_timestamper()`). Orden de lo que falta: endpoint de sello en el motor (bajo `/api/pdf/*`
  con `X-Engine-Key`), syslog con TLS (RFC 5425) ampliando `siem.service` (no una variable nueva), copia opcional en S3
  con Object Lock, reintentos y alertas.
- **T-08.4 Verificador.** Orden: `tools/audit-verify` (Python, sin dependencias del servidor) que lee una exportación
  JSONL y la lista de anclas, recalcula hashes y raíces, verifica los tokens TSA e informa del primer punto de ruptura.
  Aceptación: exportación íntegra, con un evento alterado, con uno borrado y con la cadena recalculada sin ancla.
- **T-08.5 Exportación firmada.** Hecho: CSV con `chainSeq` y `hash` (máx. 10 000, auditado). Falta: `prevHash`,
  anclas y un manifiesto firmado con el certificado del departamento.

Pruebas en CI: ciclo completo (generar eventos, anclar con la TSA de test, exportar, alterar y detectarlo).

### PD-04 Identificación del paciente (fase 2, fuera del piloto)

Reducido a identificar al paciente; la integración con el HIS está aplazada. La confirmación del paciente en la tablet se
activa o desactiva desde el panel de IT, nunca fija en el código.

| ID | Tarea | Estado |
| --- | --- | --- |
| T-04.0 | Descubrimiento del HIS con el cliente (H-04) | Aplazada |
| T-04.1 | Modelo de datos de paciente y episodio | Parcial: existe `Document.externalId`; NHC, DNI y nombre solo en `extractedMetadata`. `identificationMethod` ya existe en `SignatureSlot` con otro significado: usar otro nombre |
| T-04.2a | Estrategias de identificación | Parcial: hoy regex sobre el texto del PDF (`document-intelligence.service.ts`) o el campo `patient` de la API v1. Falta la interfaz común `PatientIdentifier`, la estrategia por nombre de archivo, el orden configurable y la confianza |
| T-04.2b | Lectura QR y DataMatrix | Aplazada |
| T-04.3 | API de entrada | Parcial: se mantiene `POST /api/v1/documents`; falta añadir episodio y tipo documental |
| T-04.4 | Confirmación en la tablet | Parcial: `SignerIdentityDialog` ya propone nombre y DNI. Falta la pantalla previa con NHC parcial y tipo, la fecha de nacimiento y su evento de auditoría |
| T-04.5 | Outbox y conectores (carpeta, FHIR, HL7) | Aplazada: base en la cola de webhooks (`WebhookDelivery`) |
| T-04.6 | Informe de conciliación | Aplazada |

Los documentos sin paciente identificado deberían quedar en `PENDIENTE_IDENTIFICACION` (Anexo A); hoy siguen `PENDING`.

### PD-10 Cumplimiento RGPD y ENS (fases 0 a 3)

La biometría de firma es un dato de categoría especial (RGPD art. 9) y un hospital público exige el ENS (RD 311/2022) en
categoría MEDIA como mínimo. Gran parte es documentación y proceso; este apartado no sustituye el asesoramiento jurídico.

| Ámbito | Entregable | Responsable |
| --- | --- | --- |
| Base jurídica | Registro de actividades con la firma biométrica como actividad propia | DPD, con apoyo del proveedor |
| Evaluación de impacto | EIPD (art. 35) de la biometría | DPD + proveedor |
| Información al paciente | Texto antes de firmar y alternativa no biométrica | Hospital; el producto lo permite configurar |
| Conservación | Plazos por tipo documental y purga automática | Producto |
| Encargo de tratamiento | Contrato art. 28 si el proveedor da soporte | Legal |
| ENS | Declaración o certificación, análisis de riesgos, política de seguridad | Proveedor + hospital |

| ID | Tarea | Estado |
| --- | --- | --- |
| T-10.1 | Retención configurable | Parcial: `RETENTION_YEARS` global con purga diaria que anonimiza (decidido: purgar es anonimizar). Falta: por departamento y tipo documental, exportar y purgar, `legalHold` y el hash del documento en `DOCUMENT_PURGED` |
| T-10.2 | Información y alternativa | Parcial: texto informativo por departamento con su huella en las evidencias. Falta: por plantilla, y la firma sin biometría elegida a propósito y reflejada en el PDF |
| T-10.3 | Derecho de acceso | Hecha: búsqueda por NHC o DNI y exportación ZIP auditada |
| T-10.4 | Matriz ENS y guía de configuración segura | Pendiente. Orden: `docs/ENS_MATRIZ.md` con cada medida del anexo II aplicable a categoría MEDIA (responsable y evidencia, sin celdas vacías) y `docs/GUIA_CONFIGURACION_SEGURA.md` (incluye el riesgo residual del `.p12`). La revisa un consultor ENS |
| T-10.5 | Borrador de EIPD | Hecha: `docs/EIPD_FIRMA_BIOMETRICA.md`, pendiente de validar por el DPD (H-08) |

### Objetivos no funcionales y T-09.6

Objetivos propuestos para un hospital mediano (un servidor, hasta 150 tablets), a confirmar con el primer cliente.
Línea base en `docs/rendimiento-base.md` (medida antes de PostgreSQL: hay que repetirla).

| Métrica | Objetivo | Cómo se mide |
| --- | --- | --- |
| PDF impreso → visible en la tablet | p95 ≤ 3 s | k6 + marca de tiempo en auditoría |
| Firma enviada → PDF sellado con TSA | p95 ≤ 5 s, p99 ≤ 10 s | k6 contra TSA simulada con 300 ms |
| Tablets conectadas por servidor | 150 simultáneas | k6 WebSocket |
| Carga sostenida | 30 documentos por minuto durante 1 h sin errores | k6 |
| Tamaño máximo de PDF | 20 MB y 100 páginas | Test de límite en backend y motor |
| Pérdida máxima de datos (RPO) | ≤ 15 min (hoy ~1 min con el WAL) | Archivado WAL + prueba de restauración |
| Tiempo de recuperación (RTO) | ≤ 4 h con un servidor (ADR-0007) | Simulacro documentado |
| Disponibilidad en horario asistencial | 99,5 % | Monitorización de `/api/health` |
| Firma sin conexión | Hasta 12 h (ADR-0016) y el número de firmas que fije T-07.2 | E2E con red cortada |
| Vulnerabilidades | 0 críticas o altas con arreglo disponible | `npm audit` y `pip-audit` en la CI |

**T-09.6 Pruebas de carga continuas.** Pendiente. Orden: job nocturno con los escenarios de `e2e-tests/load/` y estos
umbrales como `thresholds` de k6 (`run.sh` ya admite `LOAD_ENFORCE_THRESHOLDS=1`), informe como artefacto y comparación
con `docs/rendimiento-base.md`; abrir un issue si una métrica empeora más de un 10 %.

## Criterios de salida de cada fase

Una fase no se cierra hasta cumplir todos sus criterios. Los marcados (H) los confirma una persona.

| Fase | Criterios |
| --- | --- |
| 1 Plataforma segura | Suite completa contra PostgreSQL; test de fuga entre tenants sin fallos; restauración probada; agentes con mTLS en preproducción; ningún certificado autofirmado; rendimiento no peor que la línea base en más de un 10 % |
| 2 Producto clínico | E2E de identificación y confirmación del paciente; E2E de conflicto offline; el verificador de auditoría detecta alteración, borrado y recadenado; auditoría externa sin hallazgos críticos o altos abiertos (H) |
| 3 Escala y cierre | Objetivos no funcionales cumplidos; matriz ENS revisada por un consultor (H); EIPD validada por el DPD (H); simulacro de recuperación dentro del RTO |

## Tareas humanas

| ID | Tarea | Cuándo | Desbloquea |
| --- | --- | --- | --- |
| H-01 | Ceremonia de claves biométricas con dos custodios y un testigo | Antes del piloto | Piloto |
| H-02 | Contratar dos TSA cualificadas (se configuran en la pantalla «Sello de tiempo») y obtener el certificado de sello (.p12) | Ahora | Piloto |
| H-04 | Descubrimiento del HIS con IT del hospital | Aplazada: sin cliente con HIS | PD-04 |
| H-05 | Configurar el MDM, distribuir la CA a las tablets y probar la guía de T-06.4 | Antes del piloto | Cierre de fase 1 |
| H-06 | Contratar y supervisar la auditoría externa de seguridad | Final de fase 2 | Cierre de fase 2 |
| H-07 | Certificado de firma de código para el MSI y secretos en GitHub | Antes de compilar el MSI | T-05.4 |
| H-08 | Validación de la EIPD por el DPD y revisión ENS por un consultor | Fase 3 | Cierre de fase 3 |

Las tareas de IT, DPO y Dirección para arrancar el piloto están en `docs/PILOTO_PENDIENTES.md`.

## Decisiones y riesgos

Las decisiones las toma el responsable del producto. Las de arquitectura, contratos o seguridad están en `docs/adr/`
(índice en `docs/adr/README.md`). Estas otras se tomaron el 2026-11-29 al contrastar el plan con el código:

| Asunto | Decisión | Afecta a |
| --- | --- | --- |
| Origen de las claves públicas biométricas | La BD por departamento (no un Docker secret) | T-01.1 |
| Shamir implementado a mano | Sustituirlo por una librería auditada | T-01.4 |
| Modo standalone (sin Docker) | Retirado al pasar a PostgreSQL | T-02.1 |
| API de entrada del HIS | Se mantiene `/api/v1/documents` y se amplía con episodio y tipo documental | T-04.3 |
| Confirmación del paciente en la tablet | Activable desde el panel de IT, nunca fija en el código | T-04.4 |
| Firmas pendientes al cerrar sesión | Se conservan selladas para el servidor y se envían al volver la red (ADR-0016) | T-07.1 |
| Alcance del modo offline | Solo encolar firmas; no se descargan documentos | T-07.2 |
| Significado de «purgar» | Anonimizar conservando la cadena, como hoy | T-10.1 |
| Raíces Merkle de la auditoría | Una por departamento | T-08.2 |

Riesgos principales:

- **Firmas antiguas sin AAD ni B-LT:** no se mejoran retroactivamente. Mitigación: ampliar a B-LTA mientras los
  certificados sigan vigentes y documentar el nivel de cada documento.
- **Dependencia del MDM del hospital:** sin MDM, la confianza TLS y el borrado remoto quedan débiles. Mitigación: exigir
  MDM como requisito de despliegue.
- **Código de seguridad que compila pero es incorrecto:** revisión humana obligatoria en lo marcado H y auditoría externa
  al cerrar la fase 2.
- **Recuperación a un instante:** los PDF no van en el repositorio de pgBackRest; tras un PITR, los firmados después del
  instante quedan en `uploads` sin fila en la BD. El repositorio está por defecto en el mismo disco (la guía de IT pide
  moverlo).
- **Mantenimiento de pgBackRest:** riesgo aceptado en ADR-0012 con revisión anual.

## Anexo A: máquina de estados del documento

Todo documento sigue esta máquina de estados y solo cambia de estado mediante `documentState.transition()` (T-00.6).
Cualquier estado nuevo exige un ADR. Cada transición genera un evento de auditoría.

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

Estados finales: `ANULADO`, `RECHAZADO` y `PURGADO`. La ampliación a B-LTA (T-03.3) no cambia el estado: crea una versión
nueva del PDF.

### Estado real en el backend (ADR-0009 y ADR-0010)

`backend/src/domain/documentState.ts` es el único código que escribe `Document.status` (enum `DocumentStatus` de
PostgreSQL); lo vigila `backend/src/__tests__/plan/t00-6-document-state.test.ts`, que recorre la matriz completa de
estados, eventos y actores. Inventario y detalle en `docs/historial-tareas/T-00.6.md`.

| Código (BD y API) | Anexo A | Diferencia aceptada |
| --- | --- | --- |
| `PENDING` | `RECIBIDO`, `PENDIENTE_IDENTIFICACION`, `LISTO_PARA_FIRMA` | No se distinguen hasta T-04.1 |
| `PROCESSING` | `EN_FIRMA` | — |
| `PENDING_TIMESTAMP` | `PENDIENTE_SELLO_TIEMPO` | ADR-0010 |
| `SEAL_ERROR` | `ERROR_SELLADO` | ADR-0010 |
| `COMPLETED` | `FIRMADO`, `SELLANDO`, `SELLADO` y también `RECHAZADO` | Firma y sellado son síncronos: `SELLANDO` no existe. La negativa del paciente queda `COMPLETED` con `consentDecision = 'REJECTED'` y se sella (D8) |
| `CANCELLED` | `ANULADO` | Solo anulan IT y la integración (API v1, solo si está `PENDING`) (D4, D11) |
| `MARKING_FOR_DELETION`, `EXPIRED` | — | Caducidad de los no firmados en dos pasos auditados (D5) |
| (marca `filename = '[PURGED].pdf'`) | `PURGADO` | La purga RGPD no cambia el estado y purga también los no firmados (D10, pendiente del DPD) |

Eventos de sellado (ADR-0010): `SEAL_PENDING` (PROCESSING → PENDING_TIMESTAMP), `SEAL_COMPLETED` (PENDING_TIMESTAMP →
COMPLETED), `SEAL_FAILED` (PROCESSING o PENDING_TIMESTAMP → SEAL_ERROR) y `SEAL_RETRY` (SEAL_ERROR → PENDING_TIMESTAMP, IT).

Transiciones del código aceptadas por el ADR-0009 que la tabla no recoge: liberación de un bloqueo abandonado (D1) y del
de otro por IT (D2), cancelación por la integración (D4), documento de revocación (D6), subida desde el panel (D7) y
firma con la sesión del profesional y el token de la tablet (D9). IT no reclama documentos para firmar (D3): los abre en
una vista previa de solo lectura. La auditoría de las subidas registra el operador real (`INGESTA-LOCAL`, el
`operatorId` del panel o `API:<clave>`); esos prefijos están reservados.

Estados del Anexo A que aún no existen: `RECIBIDO` y `PENDIENTE_IDENTIFICACION` (T-04.1), `CONFLICTO` (T-07.3) y
`ENTREGADO` (T-04.5).

## Anexo B: contratos de datos y API

Estos contratos son vinculantes: no se cambian sin un ADR. Los vigentes están en `docs/contracts/` como JSON Schema y
OpenAPI, validados en la CI (T-00.8); lo que aún no existe está en `docs/contracts/futuro/`. Alineado con el código y con
el ADR-0001 el 2026-11-30, por decisión del responsable del producto.

### Sobre biométrico v2 (vigente)

Contrato: `docs/contracts/biometric-envelope-v2.schema.json` (ADR-0001). JSON `{v: 2, alg, keyId, encryptedKey, iv,
ciphertext, binding}`, que viaja como `base64(JSON)`:

- `alg`: `RSA-OAEP-256+A256GCM` (la tablet siempre lo envía; sin `alg` se lee como ese mismo valor). No forma parte de la
  AAD. Un `alg` nuevo (por ejemplo, HPKE) exige un ADR.
- `keyId`: los 16 primeros caracteres hexadecimales del SHA-256 del SPKI de la clave pública de custodia.
- `encryptedKey`: la clave AES-256-GCM envuelta con RSA-OAEP-SHA256 (claves de 4096 bits; la tablet rechaza menos de
  3072).
- `binding`: vínculo con el documento (`documentId`, `documentSha256`, `nonce`, `signatureSha256[]`, `evidence[]`). La
  AAD de GCM es su forma canónica en texto (`CLINICSIGN-BIO-v2\n…`), definida en `biometric-binding.ts` y probada con
  `shared/contract-vectors.json`. Un sobre de un documento no se puede descifrar con la AAD de otro.

### Evento de auditoría (objetivo de PD-08)

Hoy rige `docs/contracts/audit-event.schema.json` (`AuditLog`, cadena por departamento). Objetivo: campos `seq` (entero
creciente), `id` (uuid), `tenantId`, `at` (ISO 8601 UTC, hora del servidor), `actor` (`{type: user|agent|device|system,
id}`), `action` (catálogo cerrado en código), `resource` (`{type, id}`), `documentSha256` si aplica, `ip`, `prevHash`,
`hash` (SHA-256 de la serialización canónica sin `hash`). Prohibido incluir nombre de paciente, contenido clínico o datos
biométricos. Cambiar el cálculo del `hash` invalida las cadenas existentes.

### Mensaje outbox (objetivo de PD-04, aplazado)

Hoy existe solo la cola de webhooks (`docs/contracts/webhook-delivery.schema.json`). Objetivo: `{id, tenantId, documentId,
documentVersion, connector, idempotencyKey, attempts, nextAttemptAt, lastError, status: pending|sent|dead}`;
`idempotencyKey` = `documentId:documentVersion:connector`.

### Endpoints del plan

| Método y ruta | Autenticación | Tarea | Estado |
| --- | --- | --- | --- |
| `POST /api/v1/documents` (entrada del HIS; con episodio y tipo documental) | Clave Bearer por departamento | T-04.3 | Existe; faltan los campos nuevos |
| `POST /api/v1/agents/enrollment-codes` | Sesión de IT | T-05.1 | Existe |
| `POST /api/v1/agents/enroll` | Código de un solo uso | T-05.1 | Existe |
| `POST /api/v1/agents/upload` | mTLS de agente | T-05.2 | Existe |
| `GET /api/v1/agents/manifest` | mTLS de agente | T-05.5 | Existe |
| `GET /api/setup`, `POST /api/setup` | Token de primer arranque | T-09.1 | Existe |
| `POST /api/data-subject/search`, `POST /api/data-subject/export` | Sesión de IT | T-10.3 | Existe |
| `POST /api/pdf/renew-archive-timestamp` (motor, red interna) | `X-Engine-Key` | T-03.3 | Existe |
| `POST /api/pdf/verify-attachments` (motor, red interna) | `X-Engine-Key` | T-01.3 | Existe |
| `GET /api/time` (o la cabecera `Date`) | Ninguna | T-07.4 | Pendiente |
| Sello de tiempo de las anclas, bajo `/api/pdf/*` (motor, red interna) | `X-Engine-Key` | T-08.3 | Pendiente |

### Errores

- **Backend:** JSON `{error: "texto para el usuario"}` (`backend/src/errors.ts`), con `requestId` en los 5xx inesperados
  (el detalle queda en el log con esa referencia). La API v1 responde `{error: {code, message}}` (`openapi.json`).
- **Motor:** los errores que el backend debe distinguir llevan en `detail` un objeto al estilo RFC 9457
  (`{type, code, title, message}`) con `type` estable: `/errors/tsa-unavailable` (503, ADR-0010) y
  `/errors/seal-validation-failed`.
- Un `type` o `code` nuevo se documenta aquí. No se usa `application/problem+json` en las respuestas.

## Anexo C: catálogo de configuración

Toda variable nueva se añade aquí y a su esquema de validación: `backend/src/config-schema.ts` (zod) o
`python-pdf-engine/settings.py` (pydantic). Los valores por defecto y la explicación para IT están en `.env.example`
(generado desde el esquema con `npm run gen:env-example`). Los secretos se leen siempre de un Docker secret (`*_FILE`,
montado en `/run/secrets`), nunca de una variable en claro en producción. La configuración por departamento
(retención, límites offline, conectores) vive en la base de datos, igual que la TSA de la instalación (pantalla «Sello de
tiempo» de SuperAdmin, `InstallationSetting`, secretos cifrados con `CRYPTO_SECRET`; ADR-0017).

| Variable | Servicio | Para qué |
| --- | --- | --- |
| `HTTP_PORT`, `HTTPS_PORT` | proxy (compose) | Puertos publicados |
| `UPLOADS_VOLUME_PATH`, `KEYS_VOLUME_PATH`, `SSL_CERTS_PATH`, `ENGINE_CERT_DIR`, `SECRETS_DIR` | compose | Volúmenes: PDF, claves públicas biométricas, verificación pública opcional, certificado de sello de la clínica y secretos |
| `PG_VOLUME_PATH`, `PGBACKREST_REPO_PATH`, `PGBACKREST_RETENTION_FULL` | db | Datos de PostgreSQL y repositorio cifrado de pgBackRest (mejor en otro disco o la NAS) |
| `DB_PASSWORD_FILE`, `DB_APP_PASSWORD_FILE`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER` | backend y db-migrate (entrypoint) | Conexión a PostgreSQL: el entrypoint compone `DATABASE_URL` (en desarrollo, `DATABASE_URL` directa). El backend usa `clinicsign_app`; db-migrate, `app_migrator` (ADR-0011) |
| secreto `pgbackrest_cipher_pass` | db | Cifrado del repositorio de pgBackRest |
| `PGBACKREST_FULL_DAY`, `PITR_TIMEOUT`, `BACKUP_RETENTION_DAYS` | `scripts/backup.sh`, `restore-test.sh` | Día de la copia física completa, tiempo máximo de la prueba de PITR y días que se conservan los volcados |
| `TEST_DATABASE_URL` | tests del backend | PostgreSQL de jest |
| `JWT_SECRET_FILE`, `SUPERADMIN_JWT_SECRET_FILE`, `CRYPTO_SECRET_FILE` | backend | Firma de sesiones y cifrado de datos en reposo |
| `ENGINE_API_KEY_FILE` | backend, motor | Clave interna backend → motor (≥ 32 caracteres) |
| `PYTHON_ENGINE_URL`, `PUBLIC_BASE_URL`, `VERIFY_BASE_URL` | backend | URL del motor; URL pública (agentes, tablets y QR); URL alternativa de `/verificar` |
| `NODE_ENV`, `PORT`, `IS_DOCKER`, `TRUST_PROXY`, `ALLOWED_ORIGINS`, `LOG_LEVEL` | backend | Entorno, red, CORS y nivel de log |
| `FIRST_RUN_TOKEN_FILE`, `DEFAULT_TENANT_PASSWORD`, `INITIAL_IT_PIN`, `SUPERADMIN_USERNAME`, `SUPERADMIN_INITIAL_PASSWORD`, `SEED_DEMO` | backend | Configuración inicial `/setup` (T-09.1), credenciales para instalaciones automatizadas y datos de demostración |
| `ADMIN_2FA_REQUIRED` | backend | TOTP obligatorio para IT y SuperAdmin |
| `LOGIN_RATE_LIMIT_MAX`, `SUPERADMIN_LOGIN_RATE_LIMIT_MAX`, `TELEMETRY_RATE_LIMIT_MAX`, `VERIFY_RATE_LIMIT_MAX`, `API_V1_RATE_LIMIT_PER_MINUTE` | backend | Límites de peticiones |
| `WEBHOOK_ALLOWED_HOSTS`, `WEBHOOK_ALLOW_HTTP` | backend | Destinos de los webhooks |
| `SIEM_SYSLOG_HOST`, `SIEM_SYSLOG_PORT`, `SIEM_SYSLOG_PROTOCOL`, `SIEM_APP_NAME`, `SIEM_INCLUDE_DESCRIPTION` | backend | Envío de la auditoría al SIEM |
| `RETENTION_YEARS`, `DISPLAY_TIMEZONE`, `LOCK_TIMEOUT_MINUTES`, `DEVICE_TOKEN_TTL` | backend | Conservación, zona horaria de los PDF, liberación de bloqueos y validez del token de tablet |
| `PDF_TEXT_TIMEOUT_MS`, `PDF_TEXT_MAX_PAGES` | backend | Límites del análisis de los PDF entrantes |
| `TSA_POLICY`, `PADES_RENEW_BEFORE_DAYS` | backend | Política sin TSA (`strict` o `fallback`) y antelación de la renovación del sello de archivo |
| `NTP_SERVERS`, `NTP_MAX_DRIFT_MS` | backend | Comprobación de la deriva del reloj (T-03.6) |
| `TLS_CERT_FILE` | backend | Certificado TLS público, para su estado y los avisos de caducidad (el proxy lee `tls_cert` y `tls_key` directamente) |
| `AGENT_CA_KEY_FILE`, `AGENT_CA_CERT_FILE`, `AGENT_KEY_LEGACY_UNTIL`, `UPLOAD_DUPLICATE_WINDOW_MINUTES`, `AGENT_DOWNLOADS_DIR` | backend | CA de agentes (T-05.1), fin de la clave compartida (T-05.2), ventana de duplicados (T-05.3) y descargas del agente |
| `OFFLINE_QUEUE_KEY_FILE`, `OFFLINE_SIGNATURE_MAX_HOURS` | backend | Cola de firmas sin conexión (ADR-0016) |
| `BIOMETRIC_KEYS_DIR`, `BIOMETRIC_KEY_GRACE_HOURS` | backend | Carpeta de claves biométricas y horas en que se aceptan firmas cifradas con una clave sustituida |
| `REDIS_URL` | backend | Varias réplicas (perfil `ha`, T-02.6) |
| `CUPS_SERVER` | backend | Impresión |
| `LICENSE_PUBLIC_KEY_PATH`, `LICENSE_CHECK_INTERVAL_MS` | backend | Licencia |
| `ENVIRONMENT`, `ENGINE_API_KEY`, `LOG_LEVEL` | motor | Entorno, clave interna (en claro solo en pruebas) y nivel de log |
| `ENGINE_CERT_FILE`, `ENGINE_CERT_PASSWORD(_FILE)`, `ENGINE_DEV_CERT` | motor | Certificado de sello de la clínica o autofirmado de pruebas (sin validez legal) |
| `ENABLE_TSA`, `TSA_URLS`, `TSA_URL`, `TSA_POLICY` | motor | TSA principal y de respaldo (ADR-0002); `TSA_URL` admite una sola. Alternativa a la pantalla «Sello de tiempo», que manda si tiene alguna TSA (ADR-0017) |
| `PADES_LEVEL`, `PADES_ALLOW_FETCHING`, `PADES_TRUST_ROOTS_FILE` | motor | Nivel PAdES (B-LT por defecto), descarga de OCSP/CRL y raíces de confianza |
| `AGENT_KEY` (o `LOCAL_AGENT_SECRET`), `TENANT_ID`, `API_BASE_URL`, `SPOOL_DIR`, `AGENT_CA_FILE`, `UPLOAD_TIMEOUT_MS` | agente Windows | Clave compartida (hasta retirarla), servidor, carpeta de impresión, CA del servidor y tiempo máximo de subida |
| `UPDATE_PUBLIC_KEY_FILE`, `UPDATE_BLOCKED_HOURS`, `AGENT_AUTO_UPDATE` | agente Windows | Actualización firmada (T-05.5) |

Previstas, todavía sin implementar: `AUDIT_ANCHOR_S3_*` (PD-08), `SMTP_URL_FILE` (alertas por correo, pendiente de
decisión) y `METRICS_ENABLED` (T-09.4, aplazada).

Del catálogo original no se implementan: `BIOMETRIC_PUBLIC_KEYS_FILE` (las públicas están en la BD), `SIGNER_BACKEND` y
`PKCS11_*` (T-03.5 descartada), `TLS_CHAIN_FILE` (la cadena va en `tls_cert`), `TSA_REQUIRED` (es `TSA_POLICY`),
`APP_ENV` (backend `NODE_ENV`, motor `ENVIRONMENT`), `AUDIT_ANCHOR_SYSLOG` (se amplía `SIEM_*`) y `DATABASE_URL_FILE`
(sustituida por `DB_PASSWORD_FILE` y `DB_*`, confirmado el 2026-11-30).
