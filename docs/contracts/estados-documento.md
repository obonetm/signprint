# Máquina de estados del documento

Contrato: no se cambia sin un ADR (antes era el Anexo A del plan de remediación; los ADR hasta el 0017 lo citan con ese
nombre). Cualquier estado nuevo exige un ADR y una migración (`ALTER TYPE … ADD VALUE`).

## Especificación

Todo documento sigue esta máquina de estados y solo cambia de estado mediante `documentState.transition()` (T-00.6).
Cualquier estado nuevo exige un ADR. Cada transición genera un evento de auditoría.

**Actores (ADR-0018):** «IT» es la administración del departamento, que ya solo ejerce el **SuperAdmin** trabajando en él
(no hay perfiles IT en los departamentos). «Profesional» es cualquier usuario del departamento, sea cual sea su categoría
(médico, enfermero o administrativo): todos reclaman y firman. El actor «administrativo» del código ya no se asigna a
ningún rol. Las transiciones no cambian.

| Desde | Evento | Hacia | Quién lo provoca |
| --- | --- | --- | --- |
| — | PDF subido por agente o API | `RECIBIDO` | agente, integración |
| `RECIBIDO` | paciente identificado | `LISTO_PARA_FIRMA` | sistema |
| `RECIBIDO` | no se puede identificar al paciente | `PENDIENTE_IDENTIFICACION` | sistema |
| `PENDIENTE_IDENTIFICACION` | identificación manual o reintento correcto | `LISTO_PARA_FIRMA` | IT, sistema |
| `LISTO_PARA_FIRMA` | abierto en tablet y paciente confirmado | `EN_FIRMA` | profesional |
| `EN_FIRMA` | cerrado sin firmar | `LISTO_PARA_FIRMA` | profesional |
| `EN_FIRMA` | firma recibida con versión y hash correctos | `FIRMADO` | dispositivo |
| `EN_FIRMA` | firma offline sobre versión cambiada o documento anulado | `CONFLICTO` | sistema |
| `EN_FIRMA` | el paciente rechaza firmar | `RECHAZADO` | profesional |
| `CONFLICTO` | documento reemitido | `LISTO_PARA_FIRMA` (versión nueva) | profesional, IT |
| `RECIBIDO`, `PENDIENTE_IDENTIFICACION`, `LISTO_PARA_FIRMA`, `EN_FIRMA` | anulación | `ANULADO` | IT (ADR-0009, D11: el profesional no anula; la integración por la API v1, solo si nadie lo tiene abierto) |
| `FIRMADO` | envío al motor | `SELLANDO` | sistema |
| `SELLANDO` | PDF sellado y validado como B-LT | `SELLADO` | sistema |
| `SELLANDO` | TSA no disponible | `PENDIENTE_SELLO_TIEMPO` | sistema |
| `PENDIENTE_SELLO_TIEMPO` | reintento correcto | `SELLADO` | sistema |
| `SELLANDO` | fallo de firma o de validación | `ERROR_SELLADO` | sistema |
| `ERROR_SELLADO` | reintento autorizado | `SELLANDO` | IT |
| `SELLADO` | entrega confirmada por todos los conectores | `ENTREGADO` | sistema |
| `SELLADO`, `ENTREGADO` | vence la retención sin bloqueo legal | `PURGADO` | sistema |

Estados finales: `ANULADO`, `RECHAZADO` y `PURGADO`. La ampliación a B-LTA (T-03.3) no cambia el estado: crea una versión
nueva del PDF.

## Estado real en el backend (ADR-0009 y ADR-0010)

`backend/src/domain/documentState.ts` es el único código que escribe `Document.status` (enum `DocumentStatus` de
PostgreSQL); lo vigila `backend/src/__tests__/plan/t00-6-document-state.test.ts`, que recorre la matriz completa de
estados, eventos y actores. Inventario y detalle en `git show e302611:docs/historial-tareas/T-00.6.md` (retirado).

| Código (BD y API) | Especificación | Diferencia aceptada |
| --- | --- | --- |
| `PENDING` | `RECIBIDO`, `PENDIENTE_IDENTIFICACION`, `LISTO_PARA_FIRMA` | No se distinguen hasta T-04.1 |
| `PROCESSING` | `EN_FIRMA` | — |
| `PENDING_TIMESTAMP` | `PENDIENTE_SELLO_TIEMPO` | ADR-0010 |
| `SEAL_ERROR` | `ERROR_SELLADO` | ADR-0010 |
| `COMPLETED` | `FIRMADO`, `SELLANDO`, `SELLADO` y también `RECHAZADO` | Firma y sellado son síncronos: `SELLANDO` no existe. La negativa del paciente queda `COMPLETED` con `consentDecision = 'REJECTED'` y se sella (D8) |
| `CANCELLED` | `ANULADO` | Solo anulan IT y la integración (API v1, solo si está `PENDING`) (D4, D11) |
| `MARKING_FOR_DELETION`, `EXPIRED` | — | Caducidad de los no firmados en dos pasos auditados (D5) |
| (marca `filename = '[PURGED].pdf'`) | `PURGADO` | La purga RGPD no cambia el estado y purga también los no firmados (D10, pendiente del DPD) |

Eventos de sellado (ADR-0010): `SEAL_PENDING` (PROCESSING → PENDING_TIMESTAMP), `SEAL_COMPLETED` (PENDING_TIMESTAMP →
COMPLETED), `SEAL_FAILED` (PROCESSING o PENDING_TIMESTAMP → SEAL_ERROR) y `SEAL_RETRY` (SEAL_ERROR → PENDING_TIMESTAMP, IT).

Transiciones del código aceptadas por el ADR-0009 que la tabla no recoge: liberación de un bloqueo abandonado (D1) y del
de otro por IT (D2), cancelación por la integración (D4), documento de revocación (D6), subida desde el panel (D7) y
firma con la sesión del profesional y el token de la tablet (D9). IT no reclama documentos para firmar (D3): los abre en
una vista previa de solo lectura. La auditoría de las subidas registra el operador real (`INGESTA-LOCAL`, el
`operatorId` del panel o `API:<clave>`); esos prefijos están reservados.

Estados de la especificación que aún no existen: `RECIBIDO` y `PENDIENTE_IDENTIFICACION` (T-04.1), `CONFLICTO` (T-07.3) y
`ENTREGADO` (T-04.5).
