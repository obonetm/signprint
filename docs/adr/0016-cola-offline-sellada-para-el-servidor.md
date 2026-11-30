# ADR-0016: Cola de firmas sin conexión sellada para el servidor

- **Estado:** aceptada (2026-11-30): opción B, ventana de 12 h
- **Fecha de la propuesta:** 2026-11-30
- **Fecha de la decisión:** 2026-11-30
- **Quién decide:** obonetm (responsable del producto). Cambia cómo se autentica una firma diferida: requiere validación humana.
- **Tareas que bloquea:** T-07.1 (almacén cifrado) y, con ella, T-07.2, T-07.3 y T-07.5 (PD-07).

## Contexto y problema

Sin red, la tablet guarda cada firma en IndexedDB (`frontend-tablet/src/lib/db.ts`, tabla `pendingMutations`) y el
service worker (`frontend-tablet/public/sw.js`, `syncSignatures`) la reenvía al volver la conexión. Hoy el registro va
**en claro**: imágenes de las firmas, identificación de los firmantes (nombre, DNI), el JWT del profesional
(`authToken`, 4 h) y el token de dispositivo. Solo el vector biométrico va cifrado (sobre `RSA-OAEP-256+A256GCM`,
PD-01). Al cerrar sesión se vacía la cola (`clearSessionOfflineData`), porque el cierre invalida el JWT en el servidor
(`tokenVersion`) y la firma ya no se podría enviar.

El plan (T-07.1) pide cifrar con una clave del dispositivo no extraíble envuelta con una clave derivada del **PIN** del
profesional. Pero el plan también decidió (desfases de PD-07, 2026-11-29) que las firmas pendientes **sobrevivan al
cambio de turno** y se envíen al volver la red aunque haya entrado otro profesional. Las dos cosas no encajan:

- con la clave envuelta por el PIN, el service worker no puede descifrar la cola sin que el mismo profesional vuelva a
  escribir su PIN, así que el cambio de turno bloquea el envío;
- una `CryptoKey` con `extractable: false` impide exportarla desde JavaScript, pero el navegador la guarda en el disco
  de la tablet junto a IndexedDB: protege frente a un script, no frente a quien se lleva la tablet y lee el disco.

## Factores de decisión

- Una tablet perdida o robada no debe exponer firmas, datos de firmantes ni credenciales de la cola.
- Las firmas pendientes deben enviarse al volver la red aunque cambie el turno (decisión del 2026-11-29).
- El envío lo hace el service worker, sin interfaz y sin pedir el PIN.
- Criptografía solo con WebCrypto y `crypto` de Node (AGENTS.md), sin dependencias nuevas.
- El servidor sigue decidiendo quién puede firmar: un sobre de la cola no puede servir para firmar como otro
  profesional, en otro departamento, desde otra tablet ni dos veces.

## Opciones consideradas

### Opción A: clave del dispositivo envuelta con una clave derivada del PIN (la del plan)

AES-256-GCM por registro con una clave de dispositivo no extraíble, envuelta con PBKDF2-SHA256 (600.000 iteraciones)
del PIN del profesional.

- A favor: es lo que describe el plan; la tablet puede leer su propia cola (mostrar detalles de lo pendiente).
- En contra: rompe la decisión del cambio de turno (solo se envía cuando vuelve a entrar el mismo profesional); el
  service worker necesita la clave desenvuelta en memoria, que no tiene; un PIN de 4 a 8 dígitos es un secreto débil
  frente a un ataque sin conexión sobre el disco, aunque se use PBKDF2.

### Opción B: cola sellada para el servidor (recomendada)

1. **Clave del servidor para la cola.** Un par RSA-4096 propio de la cola offline, distinto del de custodia biométrica:
   la privada es un Docker secret nuevo (`offline_queue_key`, lo crea `setup-install.sh` y `migrate-secrets.sh`) que
   solo lee el backend; la pública la entrega el backend a la tablet al iniciar sesión, con su `keyId` (huella SPKI).
2. **Sellado en la tablet.** Cada firma pendiente se cifra con una clave AES-256-GCM nueva, envuelta con RSA-OAEP-256
   con esa pública: el mismo esquema que el sobre biométrico (`ENVELOPE_ALG`). La AAD liga el sobre a `documentId`,
   `tenantId` y el id de la firma. **La tablet no puede descifrar su propia cola:** en el disco no hay ninguna clave
   que la abra.
3. **Dentro del sobre** va la firma completa (lo que hoy se envía a `POST /api/documents/:id/sign`) y el JWT del
   profesional que firmó. **En claro** solo queda lo necesario para gestionar la cola: `documentId`, `tenantId`, id de
   la firma, fecha y reintentos.
4. **Envío.** El service worker envía el sobre a un endpoint nuevo (`POST /api/documents/:id/sign-sealed`) con el token
   de dispositivo de la tablet en la cabecera (H-2). El servidor descifra, valida y procesa la firma como una normal.
5. **Validación del JWT del sobre.** El servidor exige que sea auténtico (firma del servidor), del mismo departamento,
   profesional y tablet que reclamó el documento, y emitido hace menos de `OFFLINE_SIGNATURE_MAX_HOURS` (12 h por
   defecto). Se acepta aunque haya caducado o el profesional haya cerrado sesión después, porque la firma se hizo con
   esa sesión válida; no se acepta si el profesional está bloqueado o dado de baja, ni si la tablet está bloqueada.
6. **Idempotencia.** Cada sobre lleva un id de firma (UUID): el servidor rechaza un segundo envío del mismo id (T-07.3),
   así que un sobre copiado no sirve para firmar dos veces.
7. **Revocación (T-07.5).** Una tablet bloqueada borra su cola y vuelve al registro al recibir `DEVICE_BLOCKED`.

- A favor: una tablet robada solo contiene datos cifrados para el servidor; cumple la decisión del cambio de turno;
  el service worker no necesita ningún secreto para enviar; mismo esquema criptográfico ya revisado en PD-01; sin
  dependencias nuevas.
- En contra: la tablet no puede mostrar el detalle de lo pendiente (solo documento y fecha); es un endpoint y un
  secreto nuevos; el servidor acepta, dentro de la ventana, un JWT ya caducado o cerrado **solo** dentro de un sobre
  sellado; si se pierde `offline_queue_key`, las firmas que aún estén en las tablets no se pueden enviar (se copia
  con el resto de secretos).

## Recomendación del plan

El plan recomendaba la opción A, escrita antes de decidir que las firmas sobreviven al cambio de turno. Con esa
decisión, la opción B es la que cumple los dos objetivos (confidencialidad en reposo y envío tras el cambio de turno).

## Información que falta para decidir

- [x] Ventana máxima para enviar una firma sin conexión (`OFFLINE_SIGNATURE_MAX_HOURS`): 12 h.

## Decisión

Opción B, aceptada por obonetm el 2026-11-30, con `OFFLINE_SIGNATURE_MAX_HOURS=12` por defecto.

## Consecuencias

- **Aceptar B:** T-07.1 se implementa así (no con el PIN). Se añaden el secreto `offline_queue_key`, la variable
  `OFFLINE_SIGNATURE_MAX_HOURS` (Anexo C), el endpoint `sign-sealed` y el reparto de la clave pública al iniciar sesión.
  Al cerrar sesión ya no se vacía la cola (las firmas pendientes se conservan selladas). Las firmas en claro que
  queden en tablets con la versión anterior se sellan al actualizar la página. Los tests de aceptación comprueban que
  IndexedDB no contiene en claro firmas, nombres, DNI ni tokens.
- **Aceptar A:** se implementa la orden del plan y se revoca la decisión del cambio de turno: las firmas pendientes
  solo se envían cuando vuelve a entrar el mismo profesional.

## Referencias

- `frontend-tablet/src/lib/db.ts`, `frontend-tablet/public/sw.js`, `frontend-tablet/src/features/signatures/services/SignatureSyncService.ts`, `frontend-tablet/src/lib/crypto.ts`
- `docs/PLAN_REMEDIACION.md` (PD-07), ADR-0001 (sobre biométrico v2)
