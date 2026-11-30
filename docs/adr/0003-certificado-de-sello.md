# ADR-0003: Certificado de sello (.p12 cifrado o HSM/token PKCS#11)

- **Estado:** aceptada (modificada el 2026-11-29: solo `.p12`; ver «Modificación»). El punto 2 lo modifica el ADR-0018: un único certificado del hospital, con la contraseña cifrada en la base de datos
- **Fecha de la propuesta:** 2026-11-28
- **Fecha de la decisión:** 2026-11-28
- **Quién decide:** IT (operación y custodia) y Dirección (coste del HSM y del certificado). **Requiere validación humana**; la obtención del certificado es la tarea H-02.
- **Tareas que bloquea:** T-03.5 (firma con HSM o PKCS#11). Su aceptación es además criterio de cierre de la fase −1.

## Contexto y problema

El motor firma los PDF con un certificado de sello de la clínica o departamento. Hoy:

- `python-pdf-engine/settings.py:440-475` (`build_default_signer`, `load_default_signer`): carga un `.p12` desde `ENGINE_CERT_FILE` con la contraseña en `ENGINE_CERT_PASSWORD` (puede venir de un Docker secret), usando `SimpleSigner.load_pkcs12_data`. Sin certificado, y solo con `ENGINE_DEV_CERT=true`, genera uno de pruebas (`generate_dev_p12`, línea 410).
- Por departamento, el backend recibe el `.p12` en `backend/src/controllers/certificate.controller.ts` (línea 16-62): lo guarda como `<tenantId>.p12` (línea 49) y cifra la contraseña con `encryptString` (líneas 59-63).
- No existe soporte PKCS#11: ni `SIGNER_BACKEND` ni `PKCS11_*` aparecen en el código ni en `docs/IT_DEPLOYMENT_GUIDE.md`. T-03.5 lo añadiría con `pyhanko.sign.pkcs11`.

Con `.p12`, quien tenga acceso al servidor y a la contraseña puede copiar la clave privada de sellado; con HSM la clave no sale del dispositivo.

## Factores de decisión

- Nivel de garantía y exigencia del hospital (¿certificado cualificado de sello electrónico?).
- Coste del HSM o token, su integración en una instalación on-premise (USB en un host Docker, red del HSM) y su operación.
- Continuidad: copia de la clave, rotación y caducidad (`certificate-expiry.service.ts` ya avisa de caducidades).
- Modelo multi-departamento: un certificado por tenant o un HSM con varias claves.

## Opciones consideradas

### Opción A: `.p12` cifrado en reposo (como hoy)
- A favor: ya implementado; sin hardware; fácil de desplegar.
- En contra: la clave privada es extraíble; depende de la protección del servidor y de la contraseña.

### Opción B: HSM o token PKCS#11
- A favor: la clave no sale del dispositivo; mejor para ENS y para auditoría.
- En contra: coste, hardware y operación; hay que pasar el dispositivo al contenedor del motor; PIN como Docker secret; rendimiento y concurrencia limitados del token.

## Recomendación del plan

HSM en hospitales grandes; `.p12` cifrado como mínimo (soportar ambos, `SIGNER_BACKEND`). Recomendación, no decisión.

## Información que falta para decidir

- [ ] Tipo de certificado que obtendrá el hospital (prestador, nivel cualificado o no) y si el prestador entrega la clave solo en dispositivo cualificado (en ese caso A no es posible).
- [ ] Si los hospitales objetivo ya disponen de HSM de red o tokens y quién los opera.
- [ ] Número de departamentos (tenants) y si cada uno tendrá certificado propio.
- [ ] Requisito del cliente o de la matriz ENS (T-10.4) sobre protección de claves.
- [ ] Validación del consultor ENS/de seguridad sobre el riesgo residual de A.

## Decisión

**Aceptada el 2026-11-28 por obonetm**.

1. **El motor admite los dos tipos de almacén de la clave, elegibles con `SIGNER_BACKEND`:**
   - **`.p12` cifrado en reposo** (opción A, como hoy): es el mínimo obligatorio.
   - **HSM o token PKCS#11** (opción B): opcional, para hospitales grandes o cuando el prestador entregue la clave solo en un dispositivo cualificado.
2. **El PIN o la contraseña se pasan siempre como Docker secret.** Nunca en claro en producción.
3. **Los tests de T-03.5 necesitan un token PKCS#11 simulado** (por ejemplo, SoftHSM), que T-00.3 no incluye. Lo añade la propia T-03.5.

Siguen pendientes, y no bloquean el inicio de T-03.5:
- el tipo de certificado de cada hospital;
- la validación del consultor ENS sobre el riesgo residual del `.p12`.

## Consecuencias

- Al aceptar «ambos» (como recomienda el plan): T-03.5 se ejecuta con `pyhanko.sign.pkcs11` y se conserva el `.p12`; las pruebas deberán usar un token simulado (p. ej. SoftHSM), no hardware real. Ojo: T-00.3 (PKI de prueba) hoy no lo incluye; habría que añadirlo a su orden.
- Si solo A: T-03.5 se descarta o se aplaza; se documenta el riesgo en la guía de configuración segura (T-10.4).

## Modificación (2026-11-29)

**Decidida el 2026-11-29 por obonetm.** Sustituye los puntos 1 y 3 de la decisión:

- El motor solo admite el **`.p12` cifrado en reposo** (opción A). No se implementa PKCS#11/HSM ni `SIGNER_BACKEND`.
- **T-03.5 queda descartada.** Motivo: el `.p12` cifrado es suficiente para el proyecto, y el soporte PKCS#11 exigiría
  montar SoftHSM en los tests con un coste alto para una opción que no se va a usar.
- El punto 2 (contraseña siempre como Docker secret) sigue vigente.
- El riesgo residual (clave privada extraíble por quien acceda al servidor y a la contraseña) se documenta en la guía
  de configuración segura (T-10.4).
- Si un hospital llegara a exigir la clave en un dispositivo cualificado, habrá que reabrir esta decisión con un ADR nuevo.

## Referencias

- `python-pdf-engine/settings.py:410-475`
- `backend/src/controllers/certificate.controller.ts`, `backend/src/services/certificate-expiry.service.ts`
- `docs/PLAN_REMEDIACION.md` (PD-03, T-03.5, H-02)
