# ADR-0006: Conector HIS inicial (carpeta, FHIR o HL7 v2)

- **Estado:** aceptada
- **Fecha de la propuesta:** 2026-11-28
- **Fecha de la decisión:** 2026-11-29
- **Quién decide:** IT del hospital del primer cliente (qué interfaces expone su HIS) y Dirección (prioridad comercial). **Requiere validación humana.** Depende de H-04 / T-04.0.
- **Tareas que bloquea:** T-04.5c (conector FHIR) y T-04.5d (conector HL7 v2 MDM). T-04.5b (carpeta) no depende del ADR en el backlog.

## Contexto y problema

Qué existe hoy (PD-04):

- API v1 documentada en OpenAPI 3.1 (`backend/src/services/openapi.ts`), con claves por departamento, `externalId` único por departamento (idempotencia, línea 79) y datos del paciente.
- Webhooks firmados con cola persistente y reintentos (`backend/src/services/webhook.service.ts`; verificación del receptor en `docs/IT_DEPLOYMENT_GUIDE.md`, cabeceras `X-ClinicSign-*`). SDK TypeScript y .NET en `sdk/`.
- No hay conectores de salida hacia el HIS (carpeta, FHIR, HL7), ni tabla `outbox`, ni modelo de paciente/episodio (T-04.1, T-04.5a). Sin FHIR/HL7 en el código (solo se mencionan en el plan y en `docs/PLAN_EVOLUCION_FIRMA.md`).

Hay que elegir qué conector se construye primero; los demás quedan `pendiente` hasta que un cliente los necesite (plan, PD-04).

## Factores de decisión

- Interfaces que realmente expone el HIS del primer cliente y quién las opera.
- Esfuerzo de integración y de pruebas con simuladores (AGENTS.md prohíbe llamar a un HIS real desde tests).
- Fiabilidad: confirmaciones (ACK en MLLP), reintentos, idempotencia.
- Seguridad: transporte (MLLP sobre TLS, autenticación de FHIR) y datos de paciente en tránsito.
- Reutilización para otros clientes.

## Opciones consideradas

### Opción A: carpeta compartida
- A favor: la más simple; ya prevista (T-04.5b) y sin dependencia de este ADR.
- En contra: sin acuse de entrega; depende de permisos del sistema de archivos; sustituye al HIS solo en casos básicos.

### Opción B: FHIR (DocumentReference + Binary)
- A favor: estándar moderno, REST/JSON, autenticación configurable.
- En contra: no todos los HIS hospitalarios lo exponen todavía; variantes entre servidores.

### Opción C: HL7 v2 MDM (MLLP)
- A favor: muy extendido en hospitales; ACK obligatorio.
- En contra: MLLP sin cifrado por defecto (necesita túnel o TLS); mapeo de campos por cliente.

## Recomendación del plan

Según el HIS del primer cliente (resultado de T-04.0/H-04). El plan no fija una opción; este ADR tampoco.

## Información que falta para decidir

- [ ] Respuestas de IT del hospital a la plantilla de T-04.0 (`docs/pd-04-preguntas-his.md`, aún no creada): HIS, interfaces disponibles, identificador de paciente de referencia.
- [ ] ¿Entorno de pruebas del HIS disponible, y quién lo da?
- [ ] ¿Quién valida, desde protección de datos, la salida de documentos con datos del paciente hacia el HIS (DPD)?
- [ ] ¿Es suficiente el modelo actual de webhooks y API (el HIS recoge) o se exige que ClinicSign empuje?

## Decisión

**Aceptada el 2026-11-29 por obonetm**.

1. **De momento no se ofrece integración con el HIS a ningún cliente**, así que no se construye ningún conector.
2. **Cuando un cliente lo necesite:** primero la bandeja de salida (outbox) genérica, que generaliza la cola de webhooks actual, y el conector de carpeta; después FHIR o HL7 v2 según el HIS de ese cliente.
3. La entrada para integraciones sigue siendo la API v1 actual (`POST /api/v1/documents` con clave Bearer por departamento, OpenAPI y SDK).

## Consecuencias

- Se construye solo el conector elegido; el otro queda `pendiente`.
- Hasta que haya ADR, se ejecuta T-04.5a (outbox) y T-04.5b (carpeta), que no esperan.

## Referencias

- `backend/src/services/openapi.ts`, `backend/src/services/webhook.service.ts`, `sdk/`
- `docs/IT_DEPLOYMENT_GUIDE.md` (webhooks), `docs/PLAN_EVOLUCION_FIRMA.md`
- `docs/PLAN_REMEDIACION.md` (PD-04, T-04.0, T-04.5a a T-04.5e, H-04)
