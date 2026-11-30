# ADR-0020: Auditoría anclada fuera del servidor (PD-08)

- **Estado:** propuesta
- **Fecha de la propuesta:** 2026-11-30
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

### 4. Copia fuera del servidor (T-08.3b)

- **Syslog con TLS** (RFC 5425, TCP con TLS y la CA del SIEM) en `siem.service.ts`: nueva opción
  `SIEM_SYSLOG_PROTOCOL=tls` y la CA del colector como secreto. Cada ancla se envía también al SIEM, así el hospital
  tiene las raíces fuera del servidor aunque no mire los eventos.
- Las anclas entran en la copia de seguridad diaria (van en la base de datos y `backup.sh` ya la copia).
- **S3 con Object Lock: aplazado.** Exigiría una dependencia nueva (cliente S3) y un bucket que el hospital hoy no tiene.
  Se reconsidera si el hospital lo pide.

### 5. Exportación verificable y herramienta de verificación (T-08.4 y T-08.5)

- **Exportación** (`GET /api/audit/export`, del SuperAdmin): un ZIP con `events.jsonl` (todos los campos de la cadena,
  incluido `prevHash`), `anchors.jsonl` (con sus tokens de sello de tiempo) y `manifest.json` (departamento, rango,
  número de eventos, SHA-256 de cada archivo). El manifiesto va **firmado con el certificado de sello del hospital**
  (ADR-0019) como firma CMS separada (`manifest.json.p7s`). Firma el motor, que es quien tiene el certificado. Se audita
  con `AUDIT_EXPORTED`. El CSV actual se mantiene para leerlo en una hoja de cálculo.
- **`tools/audit-verify`** (Python, como `tools/biometric-escrow`; usa `cryptography` y `pyhanko-certvalidator`, ya
  presentes en el motor). Sin conexión con el servidor, comprueba:
  - la firma del manifiesto y los hash de los archivos;
  - la cadena de eventos (detecta **alteración, borrado e intercalado**);
  - que cada ancla corresponde a la raíz Merkle de su rango y que las anclas están encadenadas (detecta **recadenado**:
    una cadena rehecha no coincide con las raíces selladas antes);
  - cada token de sello de tiempo, contra las raíces de la TSA.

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
| 4 | T-08.3b | Syslog con TLS y envío de las anclas al SIEM | Colector TLS de prueba en el test; certificado no válido → no se envía y queda en el log |
| 5 | T-08.4 | Exportación ZIP con manifiesto firmado | La firma se valida con la PKI de pruebas; sin certificado de sello → 409 con mensaje claro |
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

## Decisiones que se piden

1. Aceptar el diseño (anclas Merkle cada hora, selladas por la TSA, copia por syslog con TLS, exportación firmada).
2. Departamentos con auditoría: **desactivar en lugar de borrar** (recomendado), o un procedimiento de borrado especial.
3. S3 con Object Lock: **aplazado** (recomendado) o incluirlo ya (dependencia nueva).

## Decisión

Pendiente de aceptar por el responsable del producto.
