# ADR-0013: Tres eventos de auditoría nuevos para los agentes Windows

- **Estado:** sustituida por ADR-0019 (2026-11-30): los eventos se conservan en el catálogo, pero ya no se emiten
- **Fecha de la propuesta:** 2026-11-29
- **Decidido por:** obonetm (responsable del producto), el 2026-11-29
- **Quién decide:** IT (responsable técnico del producto). **Requiere validación humana: cambia un contrato.**
- **Tareas que bloquea:** T-05.1 (registro y revocación de agentes) y, por ello, la fusión de la PR de PD-05.

## Contexto y problema

PD-05 (T-05.1) introduce el registro de agentes con un código de un solo uso, su certificado de cliente y su revocación
desde el panel de IT. Cada una de esas acciones debe quedar en la auditoría encadenada (M10), como ya ocurre con las
claves de la API v1 (`API_KEY_CREATED`, `API_KEY_REVOKED`).

El catálogo `eventType` de `docs/contracts/audit-event.schema.json` es contrato (Anexo A) y un test
(`json-schema-contracts.test.ts`) exige que coincida exactamente con la unión `AuditEventType` de
`backend/src/services/audit.service.ts`. Añadir eventos exige, por tanto, un ADR aceptado (AGENTS.md).

## Opciones consideradas

### Opción A: añadir tres eventos al catálogo
- `AGENT_ENROLLMENT_CODE_CREATED`: IT genera un código de registro (no se registra el código).
- `AGENT_ENROLLED`: un agente se registra con su código y recibe su certificado (operador `AGENTE`; descripción con
  id del agente y hostname).
- `AGENT_REVOKED`: IT revoca un agente.
- A favor: la auditoría y el SIEM distinguen estas acciones; coherente con `API_KEY_*`.
- En contra: cambia el contrato público del evento (los consumidores del SIEM con listas cerradas deben aceptar tres
  valores nuevos). Es un cambio aditivo.

### Opción B: reutilizar eventos existentes (p. ej. `SETTING_CHANGED`)
- A favor: no cambia el contrato.
- En contra: el filtrado por tipo deja de servir; mezcla en un mismo tipo acciones de seguridad muy distintas.

## Recomendación

Opción A.

## Decisión

Opción A, aceptada por obonetm el 2026-11-29: se añaden `AGENT_ENROLLMENT_CODE_CREATED`, `AGENT_ENROLLED` y
`AGENT_REVOKED` al catálogo `eventType` de `docs/contracts/audit-event.schema.json`, en la misma PR de PD-05.

## Consecuencias

- Aceptar A: se añaden los tres valores a `$defs.eventType.enum` de `audit-event.schema.json` (y a sus ejemplos si
  procede) en la misma PR; el test de contratos pasa sin más cambios.
- Aceptar B: se retiran los tres tipos de `audit.service.ts` y se usa un tipo existente; se pierde la distinción.
- Mientras no se acepte, el test de contratos falla en la PR de PD-05: es la barrera prevista.

## Referencias

- `backend/src/services/audit.service.ts`, `docs/contracts/audit-event.schema.json`
- `backend/src/services/agent.service.ts`, `docs/PLAN_REMEDIACION.md` (T-05.1)