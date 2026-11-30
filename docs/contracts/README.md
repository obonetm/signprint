# Contratos de ClinicSign (docs/contracts/)

Esta carpeta fija, en archivos que una máquina puede validar, los contratos de datos y de API del Anexo B de `docs/PLAN_REMEDIACION.md` (tarea T-00.8).

**Cambiar cualquiera de estos archivos exige un ADR aceptado** (`docs/adr/`, regla de `AGENTS.md`). Esto vale tanto para los esquemas como para `openapi.json` y los ejemplos. Lo que sí se puede hacer sin ADR es corregir un esquema para que describa mejor lo que el código ya hace, y el test de cada contrato avisa si divergen.

## Qué describe cada archivo: vigente frente a futuro

Los esquemas de esta carpeta describen **lo que el código hace hoy**. Lo que el Anexo B pide y todavía no existe está en `futuro/`, copiado fielmente (sin campos inventados) y marcado con `"x-estado": "futuro"`. Cada esquema declara en `x-origen` el código del que sale.

| Contrato | Vigente (hoy) | Futuro (Anexo B) |
| --- | --- | --- |
| Sobre biométrico | `biometric-envelope-v2.schema.json` | `futuro/biometric-envelope-anexo-b.schema.json` (ADR-0001 aceptado: manda el sobre v2 actual; el Anexo B y este esquema están pendientes de alinearse con él) |
| Evento de auditoría | `audit-event.schema.json` | `futuro/audit-event-anexo-b.schema.json` |
| Mensaje outbox | `webhook-delivery.schema.json` (la cola persistente de webhooks, lo más parecido que hay) | `futuro/outbox-message.schema.json` (no existe cola por documento y conector) |
| API v1 | `openapi.json` | — |

Los esquemas usan JSON Schema 2020-12. Los ejemplos válidos e inválidos de cada uno están en `examples/<nombre>.examples.json` (y `examples/futuro/`): cada caso inválido lleva en `motivo` el defecto que lo hace inválido.

### Sobre biométrico v2 (vigente)

Sale de `frontend-tablet/src/lib/crypto.ts` (lo produce), `backend/src/services/biometric-key.service.ts`, `biometric-binding.ts` y `evidence-level.ts` (lo validan) y `tools/biometric-escrow/escrow.py` (lo lee el custodio). Es el JSON `{v: 2, keyId, encryptedKey, iv, ciphertext, binding}`; en la red y en la base de datos viaja como `base64(JSON)`. RSA-OAEP (SHA-256) envuelve la clave de AES-256-GCM, y la AAD de GCM es la forma canónica (no JSON) del `binding`, definida en `biometric-binding.ts` y probada con `shared/contract-vectors.json`. El sobre v1 (sin `v` ni `binding`) queda fuera: el servidor solo lo acepta para documentos reclamados antes de A2.

### Evento de auditoría (vigente)

Sale de `backend/src/services/audit.service.ts` (tabla `AuditLog`, cadena de hash por departamento). El archivo define el registro encadenado (raíz) y dos vistas: `$defs/apiView` (lo que devuelve `GET /api/audit`) y `$defs/siemMessage` (el mensaje JSON de la línea syslog al SIEM). El catálogo `eventType` es la unión `AuditEventType` del código: un test falla si se añade un evento en un lado y no en el otro. Quien añada un evento (p. ej. `DOCUMENT_EXPIRING` de T-00.6) actualiza ambos.

### Entrega de webhook (vigente)

Sale de `backend/prisma/schema.prisma` (`WebhookDelivery`) y `backend/src/services/webhook.service.ts`. Raíz: la fila que lista IT en `GET /api/settings/webhook-deliveries`. `$defs/payload`: el cuerpo que se firma y se envía al receptor.

### OpenAPI (`openapi.json`)

No se escribe a mano aquí: lo genera `backend/src/services/openapi.ts` (la misma especificación que cada instalación sirve en `GET /api/v1/openapi.json`) con una URL base de ejemplo.

```bash
cd backend
npm run gen:openapi            # reescribe docs/contracts/openapi.json
npm run gen:openapi -- --check # falla si el archivo versionado no coincide
```

`openapi.ts` sigue siendo manual, por eso un test comprueba que cada ruta de la API v1 registrada en Express aparece en el documento y viceversa. Cubre solo la API v1 de integración (claves de departamento); el resto de rutas (`/api/*`, usadas por la tablet y el panel) no están descritas. De los endpoints nuevos del Anexo B, los de agentes (`/api/v1/agents/enrollment-codes`, `enroll`, `upload` y `manifest`) ya existen, pero van en su propio router y no están en este documento: no son API de integración. El resto (`/api/v1/integrations/documents`, etc.) no existe todavía.

## Validación

Los tests viven en `backend/src/__tests__/contracts/` y corren con `npx jest` (el job Backend de la CI):

- `json-schema-contracts.test.ts`: cada esquema es válido (modo estricto) y tiene ejemplos; los válidos cumplen y los inválidos no; los esquemas vigentes se contrastan con el código real (un sobre cifrado como lo hace la tablet, registros de `audit()`, `GET /api/audit`, el mensaje del SIEM, `shared/contract-vectors.json`).
- `openapi-contract.test.ts`: el archivo versionado es lo generado y las rutas coinciden.

Para validar se usa `ajv` 8 y `ajv-formats` (solo desarrollo del backend; MIT).

## Discrepancias entre el Anexo B y el código actual

| Anexo B | Código actual | Estado |
| --- | --- | --- |
| Sobre `{v: 2, keyId, alg, wrappedKey, iv, aad, ciphertext}` en base64url | `{v: 2, keyId, encryptedKey, iv, ciphertext, binding}` en base64 estándar, con `binding` (documentId, documentSha256, nonce, signatureSha256[], evidence[]) como AAD | Ambos se llaman «v2». ADR-0001 (aceptado): manda el del código, con `alg` |
| `keyId` = `bio-AAAA-MM` | `keyId` = 16 primeros hex del SHA-256 del SPKI | Futuro |
| `alg` admite RSA-OAEP-256 y HPKE | Solo RSA-OAEP/SHA-256; la tablet no cifra con menos de 3072 bits (`MIN_RSA_BITS`) y las claves nuevas son de 4096 | ADR-0001 |
| AAD = JSON canónico (RFC 8785) de `aad` + `keyId` | AAD = texto de líneas (`CLINICSIGN-BIO-v2\n…`), sin JSON | Futuro |
| `aad.documentVersion` | No existe versión de documento | Futuro |
| Evento: `seq`, `at`, `actor {type, id}`, `action`, `resource {type, id}`, `documentSha256`, `ip` | `chainSeq`, `timestamp`, `operatorId` (cadena), `eventType`, `documentId`; sin `ip` ni `documentSha256` | Futuro |
| `hash` = SHA-256 de la serialización canónica sin `hash` | SHA-256 de `JSON.stringify(['v1', id, tenantId, chainSeq, eventType, operatorId, documentId, timestamp, description, prevHash])`; incluye `description` | Cambiarlo invalida las cadenas existentes |
| `action`: catálogo cerrado | `eventType`: catálogo cerrado en `AuditEventType`; el SIEM cita además `DOCUMENT_DELETED`, que nadie emite | Vigente |
| Outbox por documento y conector (`documentVersion`, `connector`, `idempotencyKey`, `pending/sent/dead`) | Solo la cola de webhooks (`PENDING/DELIVERED/FAILED`, sin conector ni versión; deduplicación por `X-ClinicSign-Delivery`) | Futuro (decisión sobre el HIS, en el plan) |
| Errores RFC 9457 (`application/problem+json`) | Ningún `application/problem+json` en el código. La API v1 responde `{error: {code, message}}` (ver `components.schemas.Error` de `openapi.json`) y el resto de la API `{error: "texto"}` (`backend/src/errors.ts`) | Futuro: no cubierto por estos esquemas |
