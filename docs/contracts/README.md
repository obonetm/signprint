# Contratos de ClinicSign (docs/contracts/)

Contratos de datos y de API, en archivos que una máquina puede validar (antes, Anexos A y B del plan de remediación).

**Cambiar cualquiera de estos archivos exige un ADR aceptado** (`docs/adr/`, regla de `AGENTS.md`): esquemas,
`openapi.json`, ejemplos y la [máquina de estados](estados-documento.md). Sin ADR solo se puede corregir un esquema para
que describa mejor lo que el código ya hace; el test de cada contrato avisa si divergen.

| Contrato | Archivo |
| --- | --- |
| Máquina de estados del documento | [`estados-documento.md`](estados-documento.md) |
| Sobre biométrico | `biometric-envelope-v2.schema.json` |
| Evento de auditoría | `audit-event.schema.json` |
| Exportación verificable de la auditoría (ADR-0020) | `audit-export.schema.json` |
| Entrega de webhook | `webhook-delivery.schema.json` |
| API v1 | `openapi.json` |

Los esquemas describen **lo que el código hace hoy** (JSON Schema 2020-12) y declaran en `x-origen` el código del que
salen. Sus ejemplos válidos e inválidos están en `examples/<nombre>.examples.json`; cada caso inválido lleva en `motivo`
el defecto que lo hace inválido.

### Sobre biométrico v2

Sale de `frontend-tablet/src/lib/crypto.ts` (lo produce), `backend/src/services/biometric-key.service.ts`, `biometric-binding.ts` y `evidence-level.ts` (lo validan) y `tools/biometric-escrow/escrow.py` (lo lee el custodio). Es el JSON `{v: 2, keyId, encryptedKey, iv, ciphertext, binding}`; en la red y en la base de datos viaja como `base64(JSON)`. RSA-OAEP (SHA-256) envuelve la clave de AES-256-GCM, y la AAD de GCM es la forma canónica (no JSON) del `binding`, definida en `biometric-binding.ts` y probada con `shared/contract-vectors.json`. El servidor solo acepta sobres v2: el antiguo v1 (sin `v` ni `binding`) se retiró.

### Evento de auditoría

Sale de `backend/src/services/audit.service.ts` (tabla `AuditLog`, cadena de hash por departamento). El archivo define el registro encadenado (raíz) y dos vistas: `$defs/apiView` (lo que devuelve `GET /api/audit`) y `$defs/siemMessage` (el mensaje JSON de la línea syslog al SIEM). El catálogo `eventType` es la unión `AuditEventType` del código: un test falla si se añade un evento en un lado y no en el otro. Quien añada un evento (p. ej. `DOCUMENT_EXPIRING` de T-00.6) actualiza ambos.

### Entrega de webhook

Sale de `backend/prisma/schema.prisma` (`WebhookDelivery`) y `backend/src/services/webhook.service.ts`. Raíz: la fila que lista IT en `GET /api/settings/webhook-deliveries`. `$defs/payload`: el cuerpo que se firma y se envía al receptor.

### OpenAPI (`openapi.json`)

No se escribe a mano aquí: lo genera `backend/src/services/openapi.ts` (la misma especificación que cada instalación sirve en `GET /api/v1/openapi.json`) con una URL base de ejemplo.

```bash
cd backend
npm run gen:openapi            # reescribe docs/contracts/openapi.json
npm run gen:openapi -- --check # falla si el archivo versionado no coincide
```

`openapi.ts` sigue siendo manual, por eso un test comprueba que cada ruta de la API v1 registrada en Express aparece en el documento y viceversa. Cubre solo la API v1 de integración (claves de departamento); el resto de rutas (`/api/*`, usadas por la tablet y el panel) no están descritas. Los endpoints de agentes (`/api/v1/agents/*`) van en su propio router y no están en este documento: no son API de integración.

## Validación

Los tests viven en `backend/src/__tests__/contracts/` y corren con `npx jest` (el job Backend de la CI):

- `json-schema-contracts.test.ts`: cada esquema es válido (modo estricto) y tiene ejemplos; los válidos cumplen y los inválidos no; los esquemas se contrastan con el código real (un sobre cifrado como lo hace la tablet, registros de `audit()`, `GET /api/audit`, el mensaje del SIEM, `shared/contract-vectors.json`).
- `openapi-contract.test.ts`: el archivo versionado es lo generado y las rutas coinciden.

Para validar se usa `ajv` 8 y `ajv-formats` (solo desarrollo del backend; MIT).

## Objetivos que aún no existen

No tienen esquema: se escribe cuando se implementan, con su ADR.

### Evento de auditoría (PD-08)

Hoy rige `docs/contracts/audit-event.schema.json` (`AuditLog`, cadena por departamento). Objetivo: campos `seq` (entero
creciente), `id` (uuid), `tenantId`, `at` (ISO 8601 UTC, hora del servidor), `actor` (`{type: user|agent|device|system,
id}`), `action` (catálogo cerrado en código), `resource` (`{type, id}`), `documentSha256` si aplica, `ip`, `prevHash`,
`hash` (SHA-256 de la serialización canónica sin `hash`). Prohibido incluir nombre de paciente, contenido clínico o datos
biométricos. Cambiar el cálculo del `hash` invalida las cadenas existentes.

Diferencias del evento de auditoría actual con el objetivo: hoy son `chainSeq`, `timestamp`, `operatorId` (cadena),
`eventType` y `documentId`, sin `ip` ni `documentSha256`; el `hash` es el SHA-256 de
`JSON.stringify(['v1', id, tenantId, chainSeq, eventType, operatorId, documentId, timestamp, description, prevHash])`.
El SIEM cita además `DOCUMENT_DELETED`, que nadie emite.

### Mensaje outbox (PD-04, aplazado)

Hoy existe solo la cola de webhooks (`docs/contracts/webhook-delivery.schema.json`). Objetivo: `{id, tenantId, documentId,
documentVersion, connector, idempotencyKey, attempts, nextAttemptAt, lastError, status: pending|sent|dead}`;
`idempotencyKey` = `documentId:documentVersion:connector`.

## Endpoints previstos y su estado

| Método y ruta | Autenticación | Tarea | Estado |
| --- | --- | --- | --- |
| `POST /api/v1/documents` (entrada del HIS; con episodio y tipo documental) | Clave Bearer por departamento | T-04.3 | Existe; faltan los campos nuevos |
| `POST /api/documents/upload` (agente Windows) | `X-Tenant-Id` + clave del agente del departamento (ADR-0019) | T-05.3 | Existe |
| `POST /api/superadmin/seal-certificate`, `GET /api/superadmin/seal-certificate` | Sesión de SuperAdmin (ADR-0019) | — | Existe |
| `GET /api/setup`, `POST /api/setup` | Token de primer arranque | T-09.1 | Existe |
| `POST /api/data-subject/search`, `POST /api/data-subject/export` | Sesión de IT | T-10.3 | Existe |
| `POST /api/pdf/renew-archive-timestamp` (motor, red interna) | `X-Engine-Key` | T-03.3 | Existe |
| `POST /api/pdf/verify-attachments` (motor, red interna) | `X-Engine-Key` | T-01.3 | Existe |
| `GET /api/time` (o la cabecera `Date`) | Ninguna | T-07.4 | Pendiente |
| Sello de tiempo de las anclas, bajo `/api/pdf/*` (motor, red interna) | `X-Engine-Key` | T-08.3 | Pendiente |

## Errores

- **Backend:** JSON `{error: "texto para el usuario"}` (`backend/src/errors.ts`), con `requestId` en los 5xx inesperados
  (el detalle queda en el log con esa referencia). La API v1 responde `{error: {code, message}}` (`openapi.json`).
- **Motor:** los errores que el backend debe distinguir llevan en `detail` un objeto al estilo RFC 9457
  (`{type, code, title, message}`) con `type` estable: `/errors/tsa-unavailable` (503, ADR-0010) y
  `/errors/seal-validation-failed`.
- Un `type` o `code` nuevo se documenta aquí. No se usa `application/problem+json` en las respuestas.
