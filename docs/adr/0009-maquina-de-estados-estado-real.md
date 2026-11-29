# ADR-0009: La máquina de estados del documento modela el comportamiento real, con las decisiones del issue #11

- **Estado:** aceptada
- **Fecha de la propuesta:** 2026-11-28
- **Fecha de la decisión:** 2026-11-28
- **Quién decide:** el usuario (obonetm), responsable del producto, en el issue obonetm/signprint#11
- **Tareas que bloquea:** T-00.6 (PR #10). Condiciona T-03.2b, T-04.1, T-07.3a y PD-02 (ver «Consecuencias»).

## Contexto y problema

T-00.6 crea `backend/src/domain/documentState.ts`, el único código que escribe `Document.status`, con la tabla de
transiciones, el actor que puede provocar cada una y su evento de auditoría. La orden pide implementar el Anexo A de
`docs/PLAN_REMEDIACION.md`, pero el código real no coincide con él: el inventario de T-00.6
(`docs/historial-tareas/T-00.6.md`, «Inventario» y «Discrepancias») encontró nueve escrituras de estado y once diferencias
(D1–D11) con el Anexo A. El Anexo A exige un ADR para cualquier estado nuevo y para cambiarlo, y la revisión de
seguridad de la PR #10 dejó esas diferencias (M2) para que decidiera una persona.

Diferencias (detalle en el diario de T-00.6):

- **D1** el sistema (cron, L5) libera los bloqueos abandonados; **D2** IT libera el bloqueo de otro; **D3** IT puede
  reclamar un documento para firma; **D4** la integración (API v1) cancela; **D5** caducidad B6 con los estados
  `MARKING_FOR_DELETION` y `EXPIRED`; **D6** el servidor crea el documento de revocación (B5) a petición de un
  profesional o IT; **D7** se sube desde el panel; **D8** la negativa del paciente (B4) queda `COMPLETED` sellada, no
  `RECHAZADO`; **D9** firma con la sesión del profesional y el token de la tablet (H-2), no «el dispositivo»; **D10** la
  purga RGPD no es un estado y purga también los no firmados; **D11** el Anexo A deja anular al profesional y el código
  solo deja a IT.
- Esquema: Prisma 5.22 no admite `enum` en SQLite (error P1012, comprobado en T-00.6).
- Auditoría de las subidas: el agente y el panel registraban el operador `SYSTEM`.
- Carrera en la cancelación por la API v1: la ruta ve `PENDING` y una tablet lo reclama antes de escribir.

## Factores de decisión

- No cambiar el comportamiento visible que ya usan la API v1, los webhooks, la verificación pública y la tablet.
- Que la auditoría atribuya cada cambio a quien lo hace (no repudio).
- Mínimo privilegio para IT en la firma clínica.
- No forzar una migración de esquema que se rehará con PostgreSQL (PD-02).

## Opciones consideradas

### Opción A: reescribir el código para que siga el Anexo A tal cual
- A favor: un único modelo, el del plan.
- En contra: cambia la API v1, los webhooks y la verificación (`RECHAZADO`, `PURGADO`), quita funciones en uso
  (caducidad, liberación automática) y obliga a una migración de estados.

### Opción B: la máquina modela el comportamiento real y se decide cada diferencia
- A favor: sin roturas; cada diferencia queda aceptada o corregida de forma explícita.
- En contra: el Anexo A y el código conviven con una tabla de correspondencias hasta las tareas que los acerquen.

## Recomendación del plan

El plan pide implementar el Anexo A y exige un ADR para cualquier estado nuevo; no prevé que el código ya tuviera
estados propios. T-00.6 propuso la opción B y dejó las diferencias para decisión humana.

## Información que falta para decidir

- [ ] Revisión del DPD sobre D10 (la purga de documentos no firmados y si `PURGADO` debe ser un estado).

## Decisión

Opción B, con estas decisiones del usuario (obonetm) en el issue #11, el 2026-11-28 (texto original en el issue; aquí,
el resumen que recibió el agente):

1. **Esquema.** Sin migración de esquema hasta PD-02 (PostgreSQL): `Document.status` sigue siendo `String` y se valida
   en el dominio (`documentState.ts`).
2. **Diferencias aceptadas.** D1, D2, D4, D5, D6, D7, D9 y D10 se aceptan como comportamiento del producto; D10 queda
   pendiente de la revisión del DPD.
3. **Diferencias que se corrigen o se fijan.**
   - **D3:** IT ya no reclama documentos para firma; solo doctor y nurse. IT conserva liberar bloqueos (también el de
     otro) y cancelar.
   - **D8:** la negativa del paciente queda `COMPLETED` (con `consentDecision = 'REJECTED'`, sellada); no hay `RECHAZADO`.
   - **D11:** solo IT anula (y la integración por la API v1, D4); el profesional no. Se corrige el Anexo A.
4. **Operador real en las subidas.** La auditoría registra `INGESTA-LOCAL` para el agente del PC clínico y el
   `operatorId` del token para el panel (la API v1 ya registraba `API:<clave>`). `INGESTA-LOCAL`, los identificadores
   que empiezan por `SYSTEM` y los que empiezan por `SUPERADMIN:` quedan reservados: no se pueden dar a un profesional.
5. **Carrera en la cancelación por la API v1.** Si la ruta vio `PENDING` y una tablet lo reclamó antes de escribir, se
   responde 409 (conflicto), no 403.

## Consecuencias

- La tabla de `backend/src/domain/documentState.ts` conserva D1, D2, D4–D7 y D9 con su comentario, y su test
  (`backend/src/__tests__/security/t00-6-document-state.test.ts`) recorre la matriz completa.
- **D3, pendiente de aplicar (2026-11-28).** El panel de IT de la tablet depende hoy del reclamo: en
  `frontend-tablet/src/App.tsx` la vista de IT (`isAdmin`, rol IT o SuperAdmin) abre un documento pendiente con
  plantilla mediante `useClaimDocument` (`POST /api/documents/:id/claim`) y el editor. Quitar el reclamo a IT rompería
  esa pantalla, así que T-00.6 no lo cambia y lo deja para que se decida cómo la sustituye IT (p. ej. una vista previa
  sin bloqueo). Hasta entonces la tabla sigue admitiendo `CLAIM` por IT.
- Aplicados en T-00.6: operador real en las subidas (marca `req.isLocalAgent` y `LOCAL_AGENT_OPERATOR_ID` en
  `backend/src/constants.ts`, operadores reservados en `UserService.createUser`), 409 en la carrera de la API v1 y el
  evento `DOCUMENT_EXPIRING` en `docs/contracts/audit-event.schema.json`.
- Anexo A: la anulación es de IT (D11) y la subsección «Estado real en el backend (T-00.6)» recoge estas decisiones.
- Siguen pendientes de sus tareas los estados del Anexo A que no existen: `RECIBIDO`/`PENDIENTE_IDENTIFICACION`
  (T-04.1), `CONFLICTO` (T-07.3a), `SELLANDO` y `PENDIENTE_SELLO_TIEMPO` (T-03.2/T-03.2b y ADR-0002), `ERROR_SELLADO`
  (T-03.4) y `ENTREGADO` (T-04.5). La barrera en la base de datos (enum o CHECK) se decide con PD-02.

## Referencias

- Issue obonetm/signprint#11 y PR obonetm/signprint#10.
- `docs/historial-tareas/T-00.6.md` (inventario, discrepancias, revisión SR).
- `docs/PLAN_REMEDIACION.md`, Anexo A y su subsección «Estado real en el backend (T-00.6)».
- `backend/src/domain/documentState.ts`, `backend/src/modules/documents/document.repository.ts`,
  `backend/src/middlewares/check-role.ts`, `backend/src/services/user.service.ts`.
