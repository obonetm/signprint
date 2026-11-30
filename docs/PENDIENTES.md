# Pendientes

Lo que falta, a 2026-11-30. Lo hecho está en el código, en los ADR y en el historial de git. Las tareas de IT, DPO y
Dirección para arrancar el piloto están en [PILOTO_PENDIENTES.md](PILOTO_PENDIENTES.md). Cuando termines algo, quítalo
de aquí. Los identificadores T-xx.y se conservan solo porque el código y los tests los citan; no se crean nuevos.

## Para el piloto

### Probar lo que ya está escrito

- **Agente Windows** (ADR-0005, ADR-0015, ADR-0019): compilar el MSI con WiX; WinSW real con la cuenta virtual; el
  ejecutable `pkg`; el workflow `windows-agent-msi.yml`; GPO e Intune (con `TENANT_ID` y `AGENT_KEY`); bioPDF instalado
  (nombre de la impresora y `global.ini` de la cola nueva). Configurar `WINSW_SHA256`.
- **En Docker:** `verify-containers.sh` sin la CA de agentes, la migración `0009`, el TLS (secretos, endurecimiento y
  `openssl s_client`), el primer arranque con `/setup`, la migración `0010` (roles del ADR-0018 y cuentas SuperAdmin) y la cola de firmas sin conexión.
- **En tablets reales:** la cola sellada sin conexión, sus límites (20 firmas, 12 h, reloj a menos de 5 min) y el borrado al bloquear la tablet.

### Desarrollo

- **Firma sin conexión, lo que queda:** la E2E de Playwright con la red cortada (firmar sin conexión, anular el
  documento en el servidor, reconectar y ver el conflicto). Si se quiere un estado de documento CONFLICTO o un evento
  de auditoría para los rechazos, necesita ADR (hoy el conflicto se muestra en la tablet y el documento no cambia).
- **Auditoría anclada fuera del servidor (PD-08):** plan y decisiones en el [ADR-0020](adr/0020-auditoria-anclada-fuera-del-servidor.md)
  (propuesta, pendiente de aceptar). Una rama y una PR, en este orden:
  - T-08.1: auditoría solo de inserción (REVOKE y trigger); un departamento con auditoría se desactiva en vez de borrarse.
  - T-08.2: ancla horaria por departamento con la raíz Merkle (RFC 6962) de los eventos nuevos, encadenada
    (`AuditAnchor`, `AUDIT_CHAIN_SEALED`).
  - T-08.3: sello de tiempo de cada ancla con la TSA (`POST /api/pdf/timestamp` del motor, con reintento) y syslog con
    TLS que envía también las anclas. S3 con Object Lock, aplazado.
  - T-08.4: exportación ZIP (`events.jsonl`, `anchors.jsonl`, `manifest.json`) con el manifiesto firmado con el
    certificado de sello del hospital.
  - T-08.5: `tools/audit-verify`, que verifica la exportación sin el servidor y detecta alteración, borrado, intercalado,
    recadenado y sellos falsos.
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
  de [rendimiento-base.md](rendimiento-base.md) (T-09.6; `run.sh` ya admite `LOAD_ENFORCE_THRESHOLDS=1`).
- **E2E** con un certificado de una CA de test en la que confía el navegador (registro del service worker).

### Personas

- Contratar dos TSA cualificadas (se configuran en la pantalla «Sello de tiempo») y el certificado de sello `.p12`.
- Ceremonia de claves biométricas con dos custodios y un testigo ([CEREMONIA_CLAVES.md](CEREMONIA_CLAVES.md)).
- Configurar el MDM y probar [GUIA_MDM_TABLETS.md](GUIA_MDM_TABLETS.md) en tablets reales.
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
