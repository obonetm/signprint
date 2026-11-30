# Pendientes

Lo que falta, a 2026-11-30. Lo hecho está en el código, en los ADR y en el historial de git. Las tareas de IT, DPO y
Dirección para arrancar el piloto están al final, en su propia tabla. Cuando termines algo, quítalo de aquí. Los identificadores T-xx.y se conservan solo porque el código y los tests los citan; no se crean nuevos.

## Para el piloto

### Probar lo que ya está escrito

- **Agente Windows** (ADR-0005, ADR-0015, ADR-0019): compilar el MSI con WiX; WinSW real con la cuenta virtual; el
  ejecutable `pkg`; el workflow `windows-agent-msi.yml`; GPO e Intune (con `TENANT_ID` y `AGENT_KEY`); bioPDF instalado
  (nombre de la impresora y `global.ini` de la cola nueva). Configurar `WINSW_SHA256`.
- **En Docker:** `verify-containers.sh` sin la CA de agentes, la migración `0009`, el TLS (secretos, endurecimiento y
  `openssl s_client`), el primer arranque con `/setup`, la migración `0010` (roles del ADR-0018 y cuentas SuperAdmin) y la cola de firmas sin conexión.
- **Auditoría anclada (ADR-0020) con la TSA y el SIEM reales:** que las anclas se sellan cada hora, que llegan al SIEM
  por syslog con TLS y que `tools/audit-verify` valida una exportación con las raíces del prestador.
- **En tablets reales:** la cola sellada sin conexión, sus límites (20 firmas, 12 h, reloj a menos de 5 min) y el borrado al bloquear la tablet.

### Desarrollo

- **Firma sin conexión, lo que queda:** la E2E de Playwright con la red cortada (firmar sin conexión, anular el
  documento en el servidor, reconectar y ver el conflicto). Si se quiere un estado de documento CONFLICTO o un evento
  de auditoría para los rechazos, necesita ADR (hoy el conflicto se muestra en la tablet y el documento no cambia).
- **Retención (T-10.1):** por departamento y tipo documental, exportar antes de purgar, `legalHold` y el hash del
  documento en `DOCUMENT_PURGED`.
- **Información y alternativa (T-10.2):** texto informativo por plantilla y firma sin biometría elegida a propósito y
  reflejada en el PDF.
- **Shamir con una librería auditada** en `tools/biometric-escrow`, en lugar del propio.
- **CRL precargadas** para instalaciones sin OCSP (`PADES_LEVEL=B-LT`).
- **Correo a IT** de certificados a punto de caducar: pendiente de decidir (no hay servicio de correo; exigiría una
  dependencia nueva). Hoy avisan el log y el panel.

### Documentación y pruebas

- **Matriz ENS y guía de configuración segura (T-10.4):** `docs/ENS_MATRIZ.md` con cada medida del anexo II del RD
  311/2022 aplicable a categoría MEDIA (responsable y evidencia) y `docs/GUIA_CONFIGURACION_SEGURA.md` (incluye el
  riesgo residual del `.p12`). La revisa un consultor ENS.
- **Rendimiento:** repetir la línea base con PostgreSQL, la prueba sostenida de 1 h y un job nocturno con los umbrales
  de [DESARROLLO.md](DESARROLLO.md) (T-09.6; `run.sh` ya admite `LOAD_ENFORCE_THRESHOLDS=1`).
- **E2E** con un certificado de una CA de test en la que confía el navegador (registro del service worker).

### Personas

- Contratar dos TSA cualificadas (se configuran en la pantalla «Sello de tiempo») y el certificado de sello `.p12`.
- Ceremonia de claves biométricas con dos custodios y un testigo ([CEREMONIA_CLAVES.md](CEREMONIA_CLAVES.md)).
- Configurar el MDM y probar [GUIA_IT.md](GUIA_IT.md) en tablets reales.
- Certificado de firma de código para el MSI y sus secretos en GitHub, solo si el hospital lo exige (AppLocker/WDAC).

## Después del piloto

- Auditoría externa de seguridad.
- Validación de la EIPD por el DPD y revisión ENS por un consultor.
- Identificación del paciente (PD-04): interfaz común de identificación, estrategia por nombre de archivo, episodio y
  tipo documental en `POST /api/v1/documents`, pantalla de confirmación con NHC parcial y fecha de nacimiento
  (activable desde el panel de IT) y estado `PENDIENTE_IDENTIFICACION`.
- Aplazado por decisión: integración con el HIS (outbox, conectores, QR y conciliación; ver «Decisiones sin ADR» en
  [adr/README.md](adr/README.md)), step-ca con ACME, observabilidad (`/metrics`, Prometheus, Grafana) y SBOM con
  escaneo de imágenes.

## Riesgos

- **Firmas antiguas sin AAD ni B-LT:** no se mejoran retroactivamente; ampliar a B-LTA mientras los certificados sigan
  vigentes.
- **Sin MDM en el hospital**, la confianza TLS y el borrado remoto quedan débiles: exigirlo para desplegar.
- **Recuperación a un instante:** los PDF no van en el repositorio de pgBackRest; tras un PITR, los firmados después
  del instante quedan en `uploads` sin fila en la BD. El repositorio está por defecto en el mismo disco.
- **pgBackRest:** riesgo de mantenimiento aceptado en ADR-0012, con revisión anual.

## Tareas de personas para arrancar el piloto (IT, DPO, Dirección)

Estado a 2026-11-30; las de desarrollo están arriba. **Bloqueante** = sin esto no se puede empezar el piloto. **Recomendado** = conviene tenerlo, pero el piloto puede arrancar sin ello.

Responsables: **Desarrollo** (equipo del producto), **IT** (sistemas del hospital), **DPO** (Delegado de Protección de Datos), **Dirección / Servicio** (servicio clínico del piloto).

### 1. Infraestructura

| # | Tarea | Responsable | Prioridad |
|---|---|---|---|
| 1.1 | Servidor Linux con Docker y Docker Compose (o una máquina virtual). La CI construye las imágenes y prueba la BD, la copia y la restauración en Docker, pero el despliegue completo no se ha probado en un servidor del hospital | IT | Bloqueante |
| 1.2 | Primer despliegue con `setup-install.sh`, comprobación con `verify-containers.sh` y E2E contra el Docker (15 pruebas) | Desarrollo + IT | Bloqueante |
| 1.3 | Nombre DNS interno, certificado HTTPS del hospital (cadena completa en `secrets/tls_cert` y clave en `secrets/tls_key`) y `PUBLIC_BASE_URL` (también es la base del QR de verificación) | IT | Bloqueante |
| 1.4 | Cortafuegos de salida: las TSA configuradas en SuperAdmin → «Sello de tiempo» y las URL OCSP/CRL de la CA (B-LT, el nivel por defecto, las consulta). Si aplica, también el colector del SIEM y el destino de los webhooks | IT | Bloqueante (TSA) |
| 1.5 | Destino de las copias de seguridad (NAS) y un soporte aparte para las claves; contraseñas en el gestor de IT; cron diario configurado | IT | Bloqueante |
| 1.6 | **Primer ensayo de restauración** (`restore.sh --drill`) y de recuperación a un instante en el servidor del piloto. La CI ya los ejecuta cada semana (`restore-test.sh` y `--pitr`) | IT + Desarrollo | Bloqueante |
| 1.7 | Versión etiquetada para el piloto en el repositorio de GitHub | Desarrollo | Bloqueante |
| 1.8 | Publicar `/verificar` fuera de la red, si el paciente debe poder verificar desde casa (`nginx-verify-public.conf.example`) | IT | Recomendado |

### 2. Licencia, secretos y certificados

| # | Tarea | Responsable | Prioridad |
|---|---|---|---|
| 2.1 | `license.key` del hospital | Desarrollo | Bloqueante |
| 2.2 | Certificado de sello del hospital (.p12) cargado en SuperAdmin → «Certificado de sello» y comprobado (caducidad, uso de clave) | IT | Bloqueante |
| 2.3 | Servicio de sello de tiempo: contratar dos TSA cualificadas (ADR-0002) y configurarlas, con sus credenciales y raíces, en SuperAdmin → «Sello de tiempo» (ADR-0017) | IT + Dirección | Bloqueante |
| 2.4 | Probar el nivel PAdES elegido (`B-LT` por defecto, o `B-LTA`) con la TSA y la CA reales (solo se ha probado con la PKI de prueba) | IT + Desarrollo | Recomendado |
| 2.5 | Ceremonia de custodia de la clave biométrica: generar la clave con `tools/biometric-escrow` y entregar 3 partes a 3 custodios (DPO, IT, Dirección) | DPO + IT | Bloqueante |
| 2.6 | Configuración inicial en `https://<servidor>/setup` con el token de `secrets/first_run_token`: primer SuperAdmin y contraseña del departamento por defecto. Después, una cuenta SuperAdmin por técnico de informática (panel → «Cuentas SuperAdmin», ADR-0018) | IT | Bloqueante |
| 2.7 | Decidir `ADMIN_2FA_REQUIRED=true` y activar la verificación en dos pasos en todas las cuentas SuperAdmin | IT | Recomendado |

### 3. Legal y protección de datos

| # | Tarea | Responsable | Prioridad |
|---|---|---|---|
| 3.1 | EIPD revisada y firmada por el DPO (`docs/EIPD_FIRMA_BIOMETRICA.md`) | DPO | Bloqueante |
| 3.2 | Revisión jurídica de los textos que verá el paciente: información antes de firmar (RGPD art. 13), denegación y revocación | DPO + Jurídico | Bloqueante |
| 3.3 | Texto de información al paciente cargado en Configuración | IT | Bloqueante |
| 3.4 | Registro de actividades de tratamiento y, si procede, contrato de encargado del tratamiento con el proveedor | DPO | Bloqueante |
| 3.5 | Confirmar el plazo de conservación (5 años desde la firma; `RETENTION_YEARS`) frente a la normativa autonómica | DPO | Recomendado |
| 3.6 | Firma cualificada: decidir si hace falta en algún documento del piloto | Dirección + Jurídico | Recomendado |

### 4. Servicio piloto y contenidos

| # | Tarea | Responsable | Prioridad |
|---|---|---|---|
| 4.1 | Elegir el servicio y los documentos del piloto (por ejemplo, 2-3 consentimientos de uso frecuente) | Dirección / Servicio | Bloqueante |
| 4.2 | Tabla de plantillas y niveles de evidencia, aprobada | Servicio + DPO | Bloqueante |
| 4.3 | Crear las plantillas reales: campos, roles de firmante, lectura completa obligatoria, caducidad, reglas de asignación por PC o palabra clave | IT + Desarrollo | Bloqueante |
| 4.4 | Dar de alta a los profesionales en su departamento, con su categoría (médico, enfermero o administrativo; todos firman) y PIN inicial, que cada uno cambia en el primer acceso. Lo hace el SuperAdmin desde «Administrar» el departamento | IT | Bloqueante |
| 4.5 | Qué PC envía a qué tablets (grupos de tablets en Dispositivos) | IT | Recomendado |
| 4.6 | Comprobar los idiomas del paciente (castellano, catalán, inglés) y si hacen falta más | Servicio | Recomendado |

### 5. Dispositivos

| # | Tarea | Responsable | Prioridad |
|---|---|---|---|
| 5.1 | Tablets reales: prueba de firma con lápiz, cola sin conexión y Wi-Fi del servicio | IT + Desarrollo | Bloqueante |
| 5.2 | MDM en las tablets ([guía](GUIA_IT.md)): confianza en el certificado del servidor, PWA instalada, aplicación fijada y borrado remoto. Sin MDM, la confianza TLS y el borrado remoto quedan débiles | IT | Bloqueante |
| 5.3 | Inventario: nombre y número de serie de cada tablet en Configuración → Dispositivos (salen en la hoja de evidencias) | IT | Recomendado |
| 5.4 | Agente de Windows en los PC clínicos del servicio: MSI con el ID del departamento y la clave del agente (sin certificado propio, ADR-0019) y bioPDF con licencia del hospital ([guía](GUIA_IT.md)); prueba de envío (no se ha probado en un Windows real) | IT | Bloqueante |
| 5.5 | Impresión: servidor CUPS o impresora de planta, si se entrega copia en papel | IT | Recomendado |

### 6. Integraciones (opcionales en el piloto)

| # | Tarea | Responsable | Prioridad |
|---|---|---|---|
| 6.1 | HIS por la API v1: clave de API, envío de documentos y webhook de firmados; `WEBHOOK_ALLOWED_HOSTS` | IT + Integración | Recomendado |
| 6.2 | SIEM: `SIEM_SYSLOG_HOST` y driver de logs de Docker | IT / Seguridad | Recomendado |
| 6.3 | Probar el cliente .NET contra el HIS, si lo usa (la CI solo lo compila) | Desarrollo | Recomendado |

### 7. Aceptación, formación y operación

| # | Tarea | Responsable | Prioridad |
|---|---|---|---|
| 7.1 | Pruebas de aceptación con las verificaciones de `docs/DESARROLLO.md` en el entorno del piloto: ciclo completo, traspaso, denegación, revocación, verificación por CSV | Desarrollo + Servicio | Bloqueante |
| 7.2 | Formación breve: profesionales (flujo de firma y traspaso) e IT (panel, inventario, copias, incidencias) | Desarrollo | Bloqueante |
| 7.3 | Guía rápida de una página para el profesional | Desarrollo | Recomendado |
| 7.4 | Procedimientos: tablet perdida (bloquear en el inventario), servicio caído (vuelta al papel), petición de derechos del paciente (exportación F3), recuperación de una cuenta con 2FA (otro SuperAdmin puede quitársela, ADR-0018) | IT + DPO | Bloqueante |
| 7.5 | Monitorización de `/api/health` y alertas del log (TSA caída, fallo de copia) | IT | Recomendado |
| 7.6 | Criterios de éxito y métricas: documentos firmados, tiempo por firma, incidencias, satisfacción, firmas en papel evitadas | Dirección / Servicio | Bloqueante |
| 7.7 | Calendario: duración del piloto, punto de revisión intermedio y decisión de despliegue | Dirección | Bloqueante |
