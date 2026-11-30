# Pendientes

Lo que falta, a 2026-11-30. Lo hecho está en el código, en los ADR y en el historial de git. Las tareas de IT, DPO y
Dirección para arrancar el piloto están en [PILOTO_PENDIENTES.md](PILOTO_PENDIENTES.md). Cuando termines algo, quítalo
de aquí. Los identificadores T-xx.y se conservan solo porque el código y los tests los citan; no se crean nuevos.

## Para el piloto

### Probar lo que ya está escrito

- **Agente Windows** (ADR-0005, ADR-0014, ADR-0015): compilar el MSI con WiX; WinSW real con la cuenta virtual; el
  ejecutable `pkg`; el workflow `windows-agent-msi.yml`; GPO e Intune; bioPDF instalado (nombre de la impresora y
  `global.ini` de la cola nueva); el ciclo de actualización con WinSW. Configurar `WINSW_SHA256` y
  `UPDATE_PUBLIC_KEY_PEM`.
- **En Docker:** registro de agentes y mTLS (`nginx -t`, `verify-containers.sh`, jest con PostgreSQL), el manifiesto de
  actualización, el TLS (secretos, endurecimiento y `openssl s_client`), el primer arranque con `/setup` y la cola de
  firmas sin conexión.
- **En tablets reales:** la cola sellada sin conexión y el borrado al bloquear la tablet.

### Desarrollo

- **Renovación del certificado del agente:** hoy caduca al año y el agente solo avisa 30 días antes; IT tiene que volver
  a registrar cada PC a mano. Pendiente de decidir si se automatiza.
- **Límites de la cola sin conexión (T-07.2):** por departamento, número máximo de firmas pendientes y horas máximas sin
  sincronizar; la tablet bloquea la firma sin conexión al superarlos y purga lo caducado al iniciar y cada 15 min.
- **Conflictos al sincronizar (T-07.3):** ya hay 409 por versión e idempotencia por id de firma. Falta enviar
  `documentSha256`, `deviceTime` y `clockSkewMs`; aceptar solo si el documento es firmable y coinciden versión y hash;
  si no, estado `CONFLICTO` (necesita ADR: máquina de estados) con aviso y auditoría. Tests: documento anulado,
  reemplazado, firma duplicada y desfase excesivo. E2E con la red cortada.
- **Desfase de reloj de la tablet (T-07.4):** medirlo en cada conexión (cabecera `Date` o `GET /api/time`); si supera
  5 min, desactivar la firma sin conexión y avisar.
- **Auditoría anclada fuera del servidor (PD-08), una cadena por departamento:**
  - T-08.1: migración que revoca `UPDATE` y `DELETE` sobre `AuditLog` a `app_user`, con trigger que lo impide.
  - T-08.2: trabajo horario que calcula la raíz Merkle (RFC 6962) de los eventos nuevos, la encadena y la guarda.
  - T-08.3: sello de tiempo de la raíz con la TSA (endpoint del motor bajo `/api/pdf/*`), syslog con TLS ampliando
    `siem.service` y, opcional, S3 con Object Lock.
  - T-08.4: `tools/audit-verify`, que verifica una exportación y sus anclas sin depender del servidor y detecta
    alteración, borrado y recadenado.
  - T-08.5: exportación con `prevHash`, anclas y manifiesto firmado con el certificado del departamento.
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
- Certificado de firma de código para el MSI y sus secretos en GitHub.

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
