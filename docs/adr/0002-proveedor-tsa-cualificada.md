# ADR-0002: Proveedor de TSA cualificada (principal y respaldo)

- **Estado:** aceptada (punto 2 modificado por el ADR-0017 el 2026-11-30)
- **Fecha de la propuesta:** 2026-11-28
- **Fecha de la decisión:** 2026-11-28
- **Quién decide:** Dirección (contrato y coste) con IT (conectividad y operación). **Requiere validación humana**; la contratación es la tarea H-02.
- **Tareas que bloquea:** T-03.2 (TSA obligatoria con cola: T-03.2a, T-03.2b, T-03.2c). Condiciona el cierre de la fase −1 (ADR-0002 `aceptada`) y T-08.3 (sello de tiempo de las anclas de auditoría).

## Contexto y problema

El valor probatorio a largo plazo de las firmas PAdES depende de un sello de tiempo de un prestador cualificado (reglamento eIDAS). Estado real:

- `python-pdf-engine/settings.py:70` fija `DEFAULT_TSA_URL = "https://timestamp.digicert.com"` y la línea 307 lee `TSA_URL` (obliga a HTTPS, líneas 314-317). **La TSA por defecto no es un prestador cualificado de la lista de confianza de la UE.** Hay una sola URL, sin respaldo.
- `TSA_POLICY=strict|fallback`: el motor la resuelve en `settings.py:389-397` (por defecto `fallback`, línea 77) y la usa en `python-pdf-engine/main.py:60` y `:232-293`; el backend en `backend/src/services/tsa.service.ts:38` (`DEFAULT_TSA_POLICY`, que toma `DEFAULTS.TSA_POLICY = 'fallback'` de `backend/src/config-schema.ts:82`) y `:76`. Con `fallback`, si la TSA no responde el documento se sella **sin sello de tiempo** (`tsa.service.ts:240-242`, auditoría `TSA_UNAVAILABLE` en `signature.service.ts:219`).
- La orden T-03.2 introduce `TSA_REQUIRED` y `TSA_URLS` (lista ordenada) y el estado `PENDIENTE_SELLO_TIEMPO`. Hace falta saber qué proveedores habrá, con qué protocolo y credenciales.

## Factores de decisión

- Estar en la lista de confianza de la UE (EUTL) como servicio cualificado de sello de tiempo.
- Disponibilidad contractual (SLA) y coste por sello o por paquete.
- Autenticación admitida (sin credencial, usuario y clave, certificado de cliente) y compatibilidad con RFC 3161 y con `HTTPTimeStamper` de pyHanko.
- Salida a Internet permitida desde el hospital (solo sale un hash, `docs/EIPD_FIRMA_BIOMETRICA.md` línea 17 y 53), y papel del proveedor como encargado del tratamiento.
- Independencia entre principal y respaldo (distinto prestador y distinta red).

## Opciones consideradas

### Opción A: un solo prestador cualificado
- A favor: un contrato, una integración.
- En contra: si cae, los documentos quedan pendientes de sello; incumple la resiliencia que busca T-03.2.

### Opción B: dos prestadores cualificados, principal y respaldo
- A favor: tolera la caída de uno; es lo que asume `TSA_URLS` (lista ordenada).
- En contra: dos contratos y dos conjuntos de credenciales.

Prestadores citados por el plan (FNMT, Camerfirma, etc.): la lista concreta y su estado actual **debe comprobarla una persona** en la lista de confianza de la UE; este ADR no los avala.

## Recomendación del plan

Dos proveedores, principal y respaldo (opción B). Recomendación, no decisión.

## Información que falta para decidir

- [ ] Lista de prestadores cualificados vigentes y sus tarifas, SLA y protocolo de autenticación (la recopila Dirección/IT en H-02).
- [ ] Si el hospital permite la salida HTTPS a las URL de ambos prestadores desde la red del servidor (IT).
- [ ] Volumen estimado de sellos al año (cada firma sellada y cada ampliación LTA, T-03.3, consumen sellos; condiciona el contrato).
- [ ] Decisión sobre `TSA_POLICY`: el valor por defecto actual es `fallback`; T-03.2 pasa a `TSA_REQUIRED=true` en producción. Confirmar que el negocio acepta documentos «pendientes de sello» en vez de entregarlos sin sello.
- [ ] Revisión del DPD: el proveedor de TSA como encargado (solo recibe un hash).

## Decisión

**Aceptada el 2026-11-28 por obonetm**.

1. **Opción B: dos prestadores cualificados, principal y respaldo** (`TSA_URLS`, lista ordenada). Los candidatos son FNMT y Camerfirma, pero antes hay que confirmarlos en la lista de confianza de la UE y contratarlos (H-02). Este ADR no avala a ningún prestador concreto.
2. **Si no responde ninguna TSA, se espera.** El documento queda «pendiente de sello» y se reintenta. En producción nunca se entrega un documento sin sello de tiempo (`TSA_REQUIRED=true`). La política `fallback`, que hoy es la predeterminada, queda solo para desarrollo y demo.
   **Modificado por el ADR-0017 (2026-11-30):** si hay TSA configurada y no responde ninguna, se espera como arriba; si **no hay ninguna TSA configurada**, se puede sellar sin sello de tiempo, con aviso visible y un sello de tiempo posterior al configurarla.
3. **La TSA por defecto actual (DigiCert) no es cualificada.** No se usa en producción, y T-03.2 cambia el valor predeterminado.

Siguen pendientes, y no bloquean el inicio de T-03.2:
- tarifas, SLA y credenciales de los prestadores (H-02);
- confirmación de IT de que el hospital permite la salida HTTPS hacia las dos TSA;
- revisión del DPD sobre la TSA como encargada del tratamiento.

## Consecuencias

- Al aceptar, T-03.2a/b/c pueden empezar y `TSA_URLS` se documenta en el Anexo C. Las pruebas usan la TSA simulada de T-00.3, nunca la real.
- Mientras no haya decisión, el producto sigue con la TSA de DigiCert por defecto: no es cualificada, por lo que **no debe usarse en producción con pacientes reales** si se busca valor de sello cualificado.

## Referencias

- `python-pdf-engine/settings.py:70-77, 299-339, 389-397`; `python-pdf-engine/main.py:60, 128-134, 232-293`
- `backend/src/services/tsa.service.ts`, `backend/src/services/signature.service.ts:214-221`, `backend/src/config-schema.ts:82, 144`
- `docs/PLAN_REMEDIACION.md` (PD-03), `docs/EIPD_FIRMA_BIOMETRICA.md`
- Reglamento (UE) 910/2014 (eIDAS), RFC 3161
