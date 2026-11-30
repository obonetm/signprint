# ADR-0020: Auditoría anclada fuera del servidor (PD-08)

- **Estado:** aceptada
- **Fecha de la propuesta:** 2026-11-30
- **Fecha de la decisión:** 2026-11-30
- **Quién decide:** Responsable del producto (obonetm).
- **Tareas que bloquea:** T-08.1 a T-08.5 (auditoría anclada). Afecta al contrato del evento de auditoría
  (`docs/contracts/audit-event.schema.json`: formato de la exportación) y a la baja de departamentos.

## Contexto y problema

La auditoría ya tiene integridad **interna**:

- Cada departamento tiene una cadena de hash: cada registro guarda `chainSeq`, `prevHash` y `hash` (SHA-256 de los campos
  canónicos más el anterior). Toda escritura pasa por `services/audit.service.ts` y `verifyAuditChain` detecta un
  registro modificado, borrado o intercalado (`GET /api/audit/verify`).
- La consulta y la exportación CSV (con `chainSeq` y `hash`) son del SuperAdmin administrando el departamento (ADR-0018).
- Cada evento puede salir a un SIEM por syslog (`services/siem.service.ts`), por UDP o TCP **sin cifrar**.
- El tipo de evento `AUDIT_CHAIN_SEALED` existe, pero nada lo escribe.

Lo que falta es que la integridad **no dependa del propio servidor**:

1. **Quien controla la base de datos puede rehacer la cadena entera** (recadenado): borra o cambia un registro y recalcula
   todos los hashes siguientes. `verifyAuditChain` no lo detecta, porque solo compara la cadena consigo misma.
2. **La aplicación puede modificar y borrar la auditoría:** los roles `app_user` y `app_superadmin` tienen `UPDATE` y
   `DELETE` sobre `AuditLog` (migración 0002), y la baja de un departamento borra su auditoría
   (`tenant.service.ts`; antes deja la cifra y el último hash en la auditoría global).
3. **No hay prueba de tiempo** de que un registro existía en un momento dado, salvo la hora del propio servidor.
4. **La exportación no se puede verificar fuera del servidor:** no lleva `prevHash` ni ninguna firma, y no hay
   herramienta para comprobarla.
5. **El envío al SIEM no va cifrado** y es por UDP: se puede leer en la red y se puede perder.

Para el ENS (categoría MEDIA: op.exp.8 registro de la actividad y op.exp.10 protección de los registros) y para defender
una firma ante un tercero, la auditoría tiene que poder demostrarse sin fiarse del servidor que la guarda.

## Decisión propuesta

### 1. Auditoría solo de inserción en PostgreSQL (T-08.1)

- Migración: `REVOKE UPDATE, DELETE ON "AuditLog" FROM app_user, app_superadmin` y un trigger `BEFORE UPDATE OR DELETE`
  que lo rechaza siempre (también para el dueño de la tabla, salvo que la operación la haga `app_migrator` en una
  migración, que es superusuario y debe hacerse con un ADR).
- **Baja de departamentos:** un departamento con auditoría ya no se borra, se **desactiva** (`Tenant.isActive = false`,
  que ya existe). Solo se puede borrar un departamento recién creado y sin ningún evento.
- La auditoría **no se purga** automáticamente (la purga RGPD de documentos sigue igual y deja su `DOCUMENT_PURGED`). Si
  algún día hay que purgarla, será con un procedimiento propio y otro ADR.

### 2. Anclas Merkle cada hora (T-08.2)

- Tarea programada cada hora, con el cerrojo de cron que ya existe (`cron-locks`): por cada departamento con eventos
  nuevos calcula la **raíz Merkle (RFC 6962)** de los `hash` de esos eventos, en orden de `chainSeq`.
- Tabla nueva `AuditAnchor` (con RLS como el resto): departamento, `fromSeq`, `toSeq`, `merkleRoot`, `prevAnchorHash`
  (las anclas también se encadenan), `anchorHash`, fecha y el resultado del sello de tiempo. También es solo de inserción,
  salvo los campos del sello pendiente.
- Al crear un ancla se escribe un `AUDIT_CHAIN_SEALED` en la auditoría del departamento, con el rango y la raíz.

### 3. Sello de tiempo de cada ancla (T-08.3a)

- El backend pide al motor un sello RFC 3161 sobre `anchorHash` con un endpoint nuevo, `POST /api/pdf/timestamp`, que
  reutiliza la configuración de TSA de la pantalla «Sello de tiempo» (ADR-0017) y su cliente (`tsa_client.py`). Se
  guarda el token completo (DER, base64).
- Si la TSA no responde, el ancla queda **pendiente** y se reintenta en la siguiente pasada, como los documentos pendientes
  de sello (ADR-0010). Sin TSA configurada, el ancla se guarda sin sello y la pantalla lo avisa.

### 4. Copia de las anclas fuera del servidor (T-08.3b)

Fuera del servidor solo hace falta copiar las **anclas** (24 líneas al día por departamento como máximo), no los eventos:
quien controla el servidor puede rehacer la cadena y también las anclas que guarda la base de datos, pero no las que ya
han salido. Una cadena rehecha deja de coincidir con ellas.

- **Syslog con TLS, solo de las anclas y opcional** (RFC 5425: TCP con TLS y la CA del colector) en `siem.service.ts`:
  nueva opción `SIEM_SYSLOG_PROTOCOL=tls` y la CA del colector como secreto. Si el hospital tiene SIEM o un servidor de
  syslog, cada ancla se le envía al crearla. El envío de los eventos al SIEM sigue como hoy (opcional, por UDP o TCP).
- **Sin SIEM**, la copia es la de seguridad diaria al NAS (las anclas van en la base de datos y `backup.sh` ya la copia).
  Es lo mínimo: la custodia el mismo equipo de IT y entre copia y copia hay hasta 24 h sin copia externa. Queda como riesgo
  aceptado en la guía de IT.
- **S3 con Object Lock: aplazado** (decisión del 2026-11-30). Exigiría una dependencia nueva (cliente S3) y un bucket que
  el hospital hoy no tiene.

### 5. Exportación verificable y herramienta de verificación (T-08.4 y T-08.5)

- **Exportación** (`GET /api/audit/export`, del SuperAdmin): un ZIP con `events.jsonl` (todos los campos de la cadena,
  incluido `prevHash`), `anchors.jsonl` (con sus tokens de sello de tiempo) y `manifest.json` (departamento, rango,
  número de eventos y SHA-256 de cada archivo). **Sin firma del manifiesto** (decisión del 2026-11-30): la integridad la
  dan las anclas selladas por la TSA, y así no hace falta que el motor firme nada nuevo. Se audita con `AUDIT_EXPORTED`.
  El CSV actual se mantiene para leerlo en una hoja de cálculo.
- **`tools/audit-verify`** (Python, como `tools/biometric-escrow`; usa `cryptography` y `pyhanko-certvalidator`, ya
  presentes en el motor). Sin conexión con el servidor, comprueba:
  - los hash de los archivos contra el manifiesto;
  - la cadena de eventos (detecta **alteración, borrado e intercalado**);
  - que cada ancla corresponde a la raíz Merkle de su rango y que las anclas están encadenadas (detecta **recadenado**:
    una cadena rehecha no coincide con las raíces selladas antes);
  - cada token de sello de tiempo, contra las raíces de la TSA;
  - opcionalmente, que las anclas coinciden con las de una copia externa (las del SIEM o las de una exportación anterior).
  Sale con un informe legible y un código de salida distinto de 0 si algo falla.

### Lo que no cambia

- La escritura de la auditoría sigue pasando solo por `audit.service.ts`, con su cerrojo por departamento.
- El formato de `hash` y de la cadena actual no cambia: las anclas se calculan sobre los `hash` que ya existen, así que los
  eventos anteriores a este cambio quedan cubiertos desde la primera ancla.

## Plan de trabajo

Una sola rama y una PR con un commit por tarea, en este orden (cada paso se puede probar en la CI sin el siguiente):

| Orden | Tarea | Qué incluye | Pruebas que la cierran |
| --- | --- | --- | --- |
| 1 | T-08.1 | Migración (REVOKE y trigger), baja de departamento → desactivar | UPDATE y DELETE de `AuditLog` fallan con los roles de la aplicación (también por SQL directo); un departamento con auditoría no se borra |
| 2 | T-08.2 | `AuditAnchor`, Merkle RFC 6962, cron horario, `AUDIT_CHAIN_SEALED` | Vectores de prueba de RFC 6962; una pasada sin eventos nuevos no crea ancla; dos instancias no crean la misma ancla |
| 3 | T-08.3a | `POST /api/pdf/timestamp` en el motor y sellado de anclas, con reintento | Con la TSA de pruebas de `tests/`; TSA caída → pendiente y reintento; sin TSA → sin sello y aviso |
| 4 | T-08.3b | Syslog con TLS (opcional) solo de las anclas | Colector TLS de prueba en el test; certificado no válido → no se envía y queda en el log; sin SIEM no se intenta |
| 5 | T-08.4 | Exportación verificable (JSON con eventos, anclas y manifiesto) | Lleva la cadena completa con prevHash y las anclas; queda AUDIT_EXPORTED; un profesional no puede |
| 6 | T-08.5 | `tools/audit-verify` y su job en la CI | Detecta alteración, borrado, intercalado, recadenado y token de sello falso con exportaciones fabricadas en los tests |
| 7 | — | Guía de IT (cómo verificar una exportación, SIEM con TLS), `.env.example` y `PENDIENTES.md` | — |

Tamaño estimado: grande (equivalente a PD-07). No necesita nada de personas para empezar; para usarlo de verdad hacen
falta la TSA contratada y el certificado de sello del hospital, que ya son bloqueantes del piloto.

## Consecuencias

- **Un departamento con historia no se puede borrar,** solo desactivar. La pantalla de SuperAdmin debe explicarlo.
- **Un error en la auditoría ya no se corrige editándola:** se corrige con un evento nuevo que lo explique.
- **Contrato:** la exportación nueva (`events.jsonl`, `anchors.jsonl`, `manifest.json`) se añade a `docs/contracts/`
  con su esquema; el evento de auditoría no cambia.
- **Configuración nueva:** `SIEM_SYSLOG_PROTOCOL=tls` y la CA del colector (`SIEM_SYSLOG_CA_FILE`, secreto).
- **Rendimiento:** una raíz Merkle por hora y departamento es barata; el sello de tiempo es una petición a la TSA por
  ancla (24 al día por departamento como máximo).
- **Sin dependencias nuevas** en el backend y la tablet; la herramienta de verificación usa librerías que el motor ya
  tiene.

## Alternativas descartadas

- **Solo la cadena de hash actual:** no detecta el recadenado por quien controla la base de datos.
- **Sellar cada evento con la TSA:** miles de peticiones al día y coste por sello; una raíz por hora da la misma garantía.
- **Ancla diaria:** menos peticiones, pero deja hasta 24 h de eventos sin prueba externa. La hora es un buen equilibrio.
- **Blockchain pública u otros servicios de anclaje externos:** dependencia y datos fuera del hospital sin necesidad; la
  TSA cualificada ya da valor legal.
- **Borrar la auditoría con el departamento:** incompatible con una auditoría solo de inserción.

## Decisión

Aceptada por el responsable del producto (obonetm) el 2026-11-30, con estas decisiones:

1. Diseño: anclas Merkle cada hora, selladas por la TSA, y exportación verificable con `tools/audit-verify`.
2. Un departamento con auditoría se **desactiva** en lugar de borrarse.
3. S3 con Object Lock, **aplazado**.
4. Fuera del servidor solo se copian las **anclas**, por syslog con TLS y solo si el hospital tiene SIEM; sin SIEM, la
   copia diaria (riesgo aceptado).
5. La exportación **no lleva firma** del manifiesto.

## Desfases de la implementación (2026-11-30)

- **La exportación es un único JSON** (`GET /api/audit/export.json`, con `manifest`, `events` y `anchors`) en lugar de un
  ZIP: así no hace falta ninguna dependencia nueva para comprimir, y la integridad la dan la cadena y las anclas
  selladas. El esquema está en `docs/contracts/audit-export.schema.json`.
- **La copia de las anclas al SIEM es la línea `AUDIT_CHAIN_SEALED`** de la propia auditoría, que siempre sale con su
  descripción (rango, raíz Merkle y hash del ancla; sin datos personales) aunque `SIEM_INCLUDE_DESCRIPTION=false`. Con
  `SIEM_SYSLOG_PROTOCOL=tls` todo el envío al SIEM va cifrado (RFC 5425), no solo las anclas.
- **Un departamento sin actividad no genera anclas:** si desde la última ancla solo está su propio
  `AUDIT_CHAIN_SEALED`, no se crea otra.
