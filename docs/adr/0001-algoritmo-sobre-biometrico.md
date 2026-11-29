# ADR-0001: Algoritmo del sobre biométrico (RSA-OAEP o HPKE)

- **Estado:** aceptada
- **Fecha de la propuesta:** 2026-11-28
- **Fecha de la decisión:** 2026-11-28
- **Quién decide:** DPD (riesgo para los datos biométricos, art. 9 RGPD) e IT (operación de la ceremonia de claves), con la dirección técnica. **Requiere validación humana.**
- **Tareas que bloquea:** T-01.2a (sobre v2 en la tablet; en el plan figura como T-01.2). Indirectamente T-01.2b, T-01.3, T-01.4 y T-07.1 (que depende de T-01.2a).

## Contexto y problema

El vector biométrico de la firma (datos de categoría especial) se cifra en la tablet antes de salir de ella. Lo que existe hoy en el código:

- **Tablet** (`frontend-tablet/src/lib/crypto.ts`): cifrado híbrido con WebCrypto. AES-256-GCM para el contenido y RSA-OAEP con SHA-256 para envolver la clave AES (importación de la pública en la línea 92, envoltura en la línea 123). La AAD es el `binding` del documento (`bindingAad`, línea 119); el prefijo es `CLINICSIGN-BIO-v2` (`frontend-tablet/src/features/signatures/biometrics/binding.ts:11`).
- **Backend** (`backend/src/services/biometric-key.service.ts`): el sobre es `base64(JSON{ v?, keyId?, encryptedKey, iv, ciphertext, binding? })` (cabecera del archivo, líneas 14-30). Exige RSA de **al menos 3072 bits** (`MIN_RSA_BITS`, línea 36; comprobación en las líneas 185-187). Descifra con RSA-OAEP/SHA-256 en la línea 275.
- **Custodia**: el modo A5 usa la clave pública de custodia del departamento (tabla `BiometricKey`) y `tools/biometric-escrow` (Shamir 2 de 3). Con `BIOMETRIC_SERVER_KEY` distinto de `false` el backend **todavía genera y guarda una clave privada** en el servidor (líneas 95-109); eso lo elimina T-01.1, no este ADR.

El plan (T-01.2) pide un sobre JSON versionado `{v:2, keyId, alg, wrappedKey, iv, aad, ciphertext}` en base64url con AAD = `documentId|pdfSha256|keyId`. Hay que decidir el algoritmo de envoltura antes de fijar ese formato, porque el campo `alg` y el contrato del sobre (`docs/contracts/`, T-00.8) no pueden cambiarse después sin otro ADR.

## Factores de decisión

- Soporte nativo en WebCrypto de las tablets (iPadOS/Android) sin dependencias nuevas (AGENTS.md prohíbe criptografía propia y exige justificar dependencias).
- Compatibilidad con los sobres ya firmados (v1 sin AAD y v2 actual) y con `tools/biometric-escrow`.
- Tamaño del sobre incrustado en el PDF y rendimiento en tablet.
- Madurez y auditoría de las librerías si se usa HPKE.
- Resistencia a largo plazo (vida útil de los datos: años de conservación; ver `RETENTION_YEARS`).

## Opciones consideradas

### Opción A: RSA-OAEP (SHA-256) con clave de 4096 bits
- A favor: soporte nativo en WebCrypto; es lo que ya implementan tablet y backend; la herramienta de custodia ya opera con RSA; sin dependencias nuevas.
- En contra: claves y sobres más grandes; no ofrece secreto hacia adelante; RSA no es resistente a un ordenador cuántico.

### Opción B: HPKE (RFC 9180) con X25519
- A favor: sobres pequeños, diseño moderno y estándar.
- En contra: WebCrypto no lo trae de forma nativa en las tablets objetivo: exige una librería externa (hay que justificar licencia, mantenimiento y auditoría); obliga a cambiar la herramienta de custodia y el descifrado del backend; riesgo de implementación.

## Recomendación del plan

RSA-OAEP por su soporte nativo en WebCrypto; HPKE cuando haya una librería auditada (plan, «Decisiones pendientes»). Esta es una recomendación, no una decisión. Si se acepta A, conviene que el campo `alg` del sobre admita una segunda opción para migrar a HPKE sin romper el contrato.

## Información que falta para decidir

- [ ] **Tamaño de clave.** El plan habla de RSA-OAEP-**4096**, pero el código fija el mínimo en **3072** bits (`MIN_RSA_BITS`). La persona que decida debe elegir 3072 o 4096; esa elección afecta a `biometric-key.service.ts`, a `tools/biometric-escrow/escrow.py` y al contrato del sobre.
- [ ] Versiones mínimas de iPadOS/Android del parque de tablets y confirmación de que WebCrypto soporta RSA-OAEP 4096 y su rendimiento (prueba en un dispositivo real, no en un emulador).
- [ ] Criterio del DPD sobre el horizonte de protección (años de conservación) y si exige resistencia poscuántica; eso inclinaría hacia B o hacia un plan de migración.
- [ ] Si existe una librería HPKE auditada y con licencia permisiva (no AGPL/GPL) para la PWA. Tiene que comprobarla una persona.

## Decisión

**Aceptada el 2026-11-28 por obonetm** (en la sesión de orquestación, a propuesta del orquestador).

1. **Algoritmo: opción A, RSA-OAEP (SHA-256) con clave de 4096 bits.** El mínimo del código (`MIN_RSA_BITS`, hoy 3072) sube a 4096 en `backend/src/services/biometric-key.service.ts`, en la tablet y en `tools/biometric-escrow`.
2. **El sobre lleva un campo de algoritmo**, para poder migrar a HPKE (opción B) más adelante sin romper el contrato. HPKE se reconsiderará cuando haya una librería auditada y con licencia permisiva.
3. **Formato y vinculación con el documento: manda el del código actual.** Es el sobre `v2` con `binding{documentId, documentSha256, nonce, signatureSha256[], evidence[]}` y la AAD `CLINICSIGN-BIO-v2` por líneas. Está descrito en `docs/contracts/biometric-envelope-v2.schema.json` y en los vectores de `shared/contract-vectors.json`. El Anexo B (`docs/contracts/futuro/`) y la orden de T-01.2 (`documentId|pdfSha256|keyId`) deben corregirse para describir este formato. Solo se añade lo que falte, como el campo de algoritmo.

Siguen pendientes, y no bloquean el inicio de PD-01:
- probar en una tablet real el rendimiento de RSA-OAEP 4096 con WebCrypto;
- recoger el criterio del DPD sobre el horizonte de protección y la resistencia poscuántica.

## Consecuencias

- Aceptar A: T-01.2a puede empezar; el esfuerzo es menor; se acepta la deuda de no tener secreto hacia adelante ni resistencia poscuántica.
- Aceptar B: T-01.2a queda bloqueada hasta elegir y auditar la librería, y hay que rehacer `escrow.py` y el descifrado del backend.
- En ambos casos se mantiene la lectura de v1 y del v2 actual (T-01.2).

## Referencias

- `frontend-tablet/src/lib/crypto.ts`, `frontend-tablet/src/features/signatures/biometrics/binding.ts`
- `backend/src/services/biometric-key.service.ts`, `backend/src/services/biometric-binding.ts`
- `tools/biometric-escrow/README.md`
- `docs/PLAN_REMEDIACION.md` (PD-01, Anexo B), `docs/EIPD_FIRMA_BIOMETRICA.md`
- RFC 9180 (HPKE), RFC 8017 (RSA-OAEP)
