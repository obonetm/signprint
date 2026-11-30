# ADR-0010: Estados de sellado pendiente y error de sellado

- **Estado:** aceptada
- **Fecha de la propuesta:** 2026-11-29
- **Fecha de la decisión:** 2026-11-29
- **Decide:** el responsable del producto
- **Bloquea:** T-03.2 (a, b y c) y T-03.4

## Contexto y problema

La máquina de estados del documento (`backend/src/domain/documentState.ts`, ADR-0009) no tiene hoy un estado para un documento firmado que espera el sello de tiempo, ni para uno cuyo sellado ha fallado. Firma y sellado son síncronos: sin TSA, o se responde 503 (`TSA_POLICY=strict`) o se sella sin sello de tiempo (`fallback`). El ADR-0002 exige que, en producción, sin TSA no se entregue el documento como definitivo, y T-03.4 exige que un PDF que no valida no salga del sistema. El código exige un ADR para cada estado nuevo.

## Decisión

**Aceptada el 2026-11-29 por obonetm**: se registran en un ADR propio, sin modificar el ADR-0009.

1. **`PENDIENTE_SELLO_TIEMPO`**: el documento está firmado, pero ninguna TSA ha respondido. No se entrega como definitivo; el backend reintenta con retroceso exponencial (de 1 min a 1 h) y avisa a IT a los 30 minutos sin TSA. Transiciones: `SELLANDO` → `PENDIENTE_SELLO_TIEMPO` (sistema, TSA no disponible) y `PENDIENTE_SELLO_TIEMPO` → `SELLADO` (sistema, reintento correcto).
2. **`ERROR_SELLADO`**: la firma o la autovalidación con pyHanko han fallado. El documento no se entrega y se avisa a IT. Transiciones: `SELLANDO` → `ERROR_SELLADO` (sistema) y `ERROR_SELLADO` → `SELLANDO` (IT, reintento autorizado).
3. Las transiciones son las del Anexo A del plan (`docs/PLAN_REMEDIACION.md`); cada una genera su evento de auditoría y solo se aplica mediante `documentState.transition()`.
4. Los nombres en código siguen el estilo actual (valores en inglés en la BD y la API); los elige T-03.2b y los documenta en la subsección «Estado real» del Anexo A.

## Consecuencias

- T-03.2b añade los estados a `documentState.ts`, a la matriz de su test y a la tablet (aviso «firmado, pendiente de sello de tiempo», T-03.2c).
- `Document.status` es `String` (ADR-0009): no hace falta migración para los valores nuevos.

## Referencias

- ADR-0002 (TSA cualificada), ADR-0009 (máquina de estados).
- Reconocimiento de T-03.0 (`docs/archivo/pd-03-recon.md`, retirado; en git: `git show 949a08c:docs/archivo/pd-03-recon.md`).
