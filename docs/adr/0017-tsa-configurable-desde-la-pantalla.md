# ADR-0017: La TSA se configura desde la pantalla de la instalación, con credenciales y raíces propias

- **Estado:** aceptada
- **Fecha de la propuesta:** 2026-11-30
- **Fecha de la decisión:** 2026-11-30
- **Quién decide:** Responsable del producto (obonetm).
- **Tareas que bloquea:** T-03.7a, T-03.7b, T-03.7c, T-03.7d. Modifica el punto 2 del ADR-0002.

## Contexto y problema

El sellado con TSA está hecho (PD-03 cerrado), pero la puesta en producción con una TSA cualificada tiene tres huecos y
va en contra de la idea de diseño del producto: **el despliegue debe ser lean y todo lo posible se configura desde una
pantalla del propio software**, sin tocar código ni archivos.

1. **No hay autenticación ante la TSA.** El motor crea cada `HTTPTimeStamper` solo con una cabecera `User-Agent`
   (`python-pdf-engine/main.py:159`). Los prestadores cualificados privados piden usuario y contraseña, certificado de
   cliente o un token. Con el código actual no se puede conectar con ninguno de ellos.
2. **La TSA solo se configura por variables de entorno** (`ENABLE_TSA`, `TSA_URLS`, `PADES_TRUST_ROOTS_FILE`:
   `python-pdf-engine/settings.py:309-313`, `.env.example`). Cambiar de prestador exige editar `.env` y reiniciar el motor.
3. **Las raíces de confianza de la TSA son un archivo PEM montado a mano** (`PADES_TRUST_ROOTS_FILE`). Si falta la cadena
   de la TSA, B-LT no puede incrustar su información de revocación, y el error solo aparece al sellar.

Además, el producto puede empezar a funcionar en un hospital **antes** de tener contratada la TSA. Hoy eso ya es posible
(`ENABLE_TSA=false`, valor por defecto), pero contradice el punto 2 del ADR-0002 («en producción nunca se entrega un
documento sin sello de tiempo») y no deja rastro visible: el documento sale sin sello de tiempo y nadie lo ve.

Ya hay un precedente que encaja: el certificado de sello se sube desde la pantalla de IT, el motor lo valida antes de
guardarlo y la contraseña se guarda cifrada en `Setting` (`backend/src/controllers/certificate.controller.ts`). El
backend se lo pasa al motor en cada sellado (`backend/src/services/tsa.service.ts:207-208`), igual que `tsa_policy`.

El cliente previsto es privado: no aplica la TSA gratuita de las Administraciones Públicas (TS@, FNMT).

## Factores de decisión

- Despliegue lean: configurar y cambiar de prestador sin tocar código, `.env` ni reiniciar.
- Las credenciales de la TSA son secretos: cifrados en reposo, nunca en logs ni en la auditoría.
- Seguir con un solo contrato por hospital (instalación), no uno por departamento.
- Compatibilidad: las instalaciones que hoy usan las variables de entorno deben seguir funcionando.
- Poder arrancar en producción sin TSA, pero que se vea y que se pueda corregir después.
- Pruebas siempre con la TSA simulada de `tests/pki`, nunca con una real.

## Opciones consideradas

### Opción A: seguir con variables de entorno y añadir las de autenticación
- A favor: cambio pequeño en el motor.
- En contra: cada cambio de prestador o de contraseña exige editar `.env` y reiniciar; contradice la idea de diseño.

### Opción B: configuración de la instalación desde la pantalla de SuperAdmin; el backend la pasa al motor en cada sellado
- A favor: un solo lugar, sin reiniciar; reutiliza el patrón del certificado de sello; el motor sigue sin estado.
- En contra: cambia la API interna del motor y añade una tabla y una pantalla.

### Opción C: configuración por departamento
- A favor: misma pantalla que el certificado de sello.
- En contra: el contrato de TSA es del hospital; habría que repetirlo en cada departamento.

## Recomendación

**Opción B**, con las elecciones que tomó el responsable del producto el 2026-11-30:

| Pregunta | Elección |
| --- | --- |
| Ámbito | Toda la instalación, en el panel de SuperAdmin |
| Autenticación | Usuario y contraseña (HTTP básica), certificado de cliente (.p12, TLS mutuo) y cabecera con token |
| Sin TSA en producción | Se permite, con aviso visible y sello de tiempo posterior cuando se configure la TSA |
| Raíces de confianza | «Probar conexión» muestra la cadena de la TSA y se confirma la raíz; también se puede subir un PEM |

### Diseño propuesto

1. **Datos.** Tabla nueva `InstallationSetting` (clave y valor, sin `tenantId`, con control de concurrencia como
   `Setting`), con RLS que solo permite acceso a `app_superadmin`, igual que `SuperAdmin` y `GlobalTemplate`
   (ADR-0011). Guarda la lista ordenada de TSA. Para cada TSA: URL (HTTPS obligatorio), tipo de autenticación
   (`none | basic | client_cert | header`), usuario, nombre de la cabecera, raíces confirmadas (PEM) y huella
   SHA-256 de la raíz. Los secretos (contraseña, token, `.p12` de cliente y su contraseña) van cifrados con
   `encryptString` (AES-GCM, `CRYPTO_SECRET`), con un contexto que incluye la clave del ajuste, igual que `p12_password`.
   El `.p12` de cliente se guarda en la base de datos cifrado, no en disco, para que no dependa de un volumen compartido.
2. **Pantalla (SuperAdmin → «Sello de tiempo»).** Alta, orden y baja de TSA. Las credenciales se escriben pero no se
   vuelven a mostrar (solo «configurada»). El botón **«Probar conexión»** pide al motor un sello de prueba sobre un hash
   aleatorio con la configuración escrita (sin guardarla) y muestra el resultado, el certificado de la TSA y su cadena:
   sujeto, emisor, caducidad y huella SHA-256. La raíz se guarda solo cuando SuperAdmin la confirma o sube un PEM.
   La pantalla recuerda que hay que comprobar en la lista de confianza de la UE que el servicio es cualificado; el
   software no lo puede comprobar sin conexión.
3. **Motor.** Los endpoints que sellan (`/api/pdf/flatten`, `/api/pdf/sign`, `/api/pdf/renew-archive-timestamp` y el
   nuevo de sello posterior) aceptan un campo opcional `tsa_config` (JSON con URLs, tipo de autenticación y credenciales)
   y un archivo opcional `tsa_client_cert`. Con él, el motor crea cada `HTTPTimeStamper` con `auth` (básica), `headers`
   (token) o una sesión de aiohttp con contexto TLS de cliente (`.p12`), y añade las raíces confirmadas al
   `ValidationContext`. El motor no guarda nada en disco ni en memoria entre peticiones, y no escribe credenciales en
   logs. Endpoint nuevo `/api/tsa/test` para «Probar conexión».
4. **Prioridad.** Si hay TSA configurada en la pantalla, manda la pantalla. Si no, el motor usa `ENABLE_TSA`/`TSA_URLS`/
   `PADES_TRUST_ROOTS_FILE` como hoy (las instalaciones actuales no cambian). Las raíces de la pantalla se suman a las del
   archivo. Las credenciales solo se configuran en la pantalla.
5. **Arrancar sin TSA (modifica el punto 2 del ADR-0002).** Hay que distinguir dos casos:
   - **TSA sin configurar** (ni en la pantalla ni en el entorno): se permite en producción. El documento se sella sin
     sello de tiempo y queda marcado como «sin sello de tiempo» (campo en `Document`). Mientras sea así, los paneles de
     SuperAdmin y de IT muestran un aviso permanente, y la hoja de evidencias y la página de verificación lo indican.
   - **TSA configurada pero caída**: no cambia. Se aplica `strict` y el documento queda `PENDIENTE_SELLO_TIEMPO`
     (ADR-0010). Nunca se pasa en silencio a «sin sello».
6. **Sello posterior.** Al configurar la TSA, un trabajo programado (por departamento, con `runAsTenant`) añade un sello
   de tiempo de documento (DocTimeStamp) y la información de validación a los documentos marcados «sin sello de tiempo»,
   guarda la versión nueva sin borrar la anterior (como la ampliación LTA) y quita la marca. **Ese sello solo prueba que
   el documento existía en esa fecha, no la hora de la firma**, y así lo dicen la hoja de evidencias y la verificación.
7. **Lectura en el sellado.** El sellado corre con el contexto del departamento (`app_user`), que no puede leer
   `InstallationSetting`. El backend lee la configuración con `runAsSystem('configuración de TSA de la instalación', …)`,
   un uso que cruza departamentos por diseño, y la guarda en caché unos segundos.
8. **Auditoría.** Eventos nuevos: `TSA_CONFIG_CHANGED` (quién y qué cambió, sin valores secretos),
   `TSA_CONNECTION_TESTED` (resultado y huella de la raíz) y `LATE_TIMESTAMP_ADDED` (documento y fecha del sello). Este
   ADR autoriza añadirlos a `docs/contracts/audit-event.schema.json`.

## Información que falta para decidir

- [x] Caché de la configuración de 30 s (como la de tablets): un cambio tarda hasta 30 s en aplicarse en cada réplica.
      Aceptado el 2026-11-30.
- [ ] Qué prestador se contrata primero y qué autenticación pide (H-02). No bloquea: se admiten los tres tipos.

## Decisión

**Aceptada el 2026-11-30 por obonetm**: opción B con el diseño propuesto, la caché de 30 s y las cuatro elecciones de
la tabla (ámbito de la instalación; autenticación básica, certificado de cliente y cabecera con token; sellado sin TSA
configurada con aviso y sello posterior; raíces confirmadas tras «Probar conexión» o subidas en PEM).

## Consecuencias

- Se desbloquean las tareas T-03.7a (motor), T-03.7b (backend y datos), T-03.7c (pantalla) y T-03.7d (sin TSA y sello
  posterior).
- El punto 2 del ADR-0002 queda así: «Si hay TSA configurada y no responde ninguna, se espera (pendiente de sello). Si no
  hay ninguna TSA configurada, se puede sellar sin sello de tiempo, con aviso visible y sello posterior».
- Cambian contratos internos: campos nuevos en los endpoints del motor y tres eventos de auditoría.
- La TSA simulada de `tests/pki` tiene que admitir los tres tipos de autenticación para poder probarlos.
- Riesgo que se acepta: los documentos firmados antes de tener TSA tienen una hora de firma que solo pone el servidor; el
  sello posterior no lo corrige, solo acota la fecha. Hay que explicárselo al hospital antes de empezar sin TSA.
- `docs/IT_DEPLOYMENT_GUIDE.md`, `.env.example` y el Anexo C cambian: la TSA pasa a configurarse en la pantalla, y las
  variables quedan como alternativa.

## Referencias

- ADR-0002 (proveedor de TSA), ADR-0003 (certificado de sello), ADR-0010 (estados de sellado), ADR-0011 (RLS)
- `python-pdf-engine/main.py:150-170` (cliente de TSA), `python-pdf-engine/settings.py:305-340`
- `backend/src/controllers/certificate.controller.ts`, `backend/src/services/tsa.service.ts`,
  `backend/src/services/archive-renewal.service.ts`
- pyHanko `pyhanko.sign.timestamps.HTTPTimeStamper` (aiohttp: `auth`, `headers`, `session`)
- Reglamento (UE) 910/2014 (eIDAS), RFC 3161
