# ADR-0004: CA del TLS (AD CS del hospital o step-ca propia)

- **Estado:** aceptada
- **Fecha de la propuesta:** 2026-11-28
- **Fecha de la decisión:** 2026-11-29
- **Quién decide:** IT del hospital (es quien opera la PKI y el MDM). **Requiere validación humana.**
- **Tareas que bloquea:** T-06.2 (perfil ACME con step-ca) según el backlog. El plan, en la tabla de decisiones, cita T-06.1; ver discrepancia.

## Contexto y problema

Las tablets deben confiar en el certificado TLS del servidor. Hoy:

- `setup-install.sh:191` genera un certificado **autofirmado** (`openssl req -x509 ... rsa:2048`, 3650 días) y `nginx-proxy.conf:30-36` lo sirve con TLS 1.2/1.3 y HSTS (línea 56).
- No hay PKI interna, ni renovación automática, ni alertas de caducidad TLS (tareas T-06.1, T-06.2, T-06.5).
- Las tablets necesitan la raíz instalada por MDM (riesgo del plan: dependencia del MDM del hospital).

## Factores de decisión

- Existencia de AD CS u otra CA corporativa ya confiada por las tablets y los PC.
- Soporte de ACME en esa CA (AD CS no lo trae de serie) o necesidad de emisión manual/por plantilla.
- Quién renueva y cada cuánto (caducidad corta frente a carga operativa).
- Carga de operación de una CA adicional y custodia de su clave raíz.

## Opciones consideradas

### Opción A: AD CS del hospital
- A favor: la raíz ya está distribuida a los equipos; el hospital la gobierna; no añade otra CA.
- En contra: emisión y renovación pueden ser manuales; ACME no es nativo; depende del equipo de IT del hospital.

### Opción B: step-ca propia (smallstep) con ACME
- A favor: renovación automática (T-06.2); independiente del hospital.
- En contra: una CA más que operar y proteger; hay que distribuir su raíz por MDM; licencia y mantenimiento a justificar.

## Recomendación del plan

AD CS si existe; si no, step-ca. Recomendación, no decisión.

## Información que falta para decidir

- [ ] ¿El hospital tiene AD CS operativo y quién lo administra (IT)?
- [ ] ¿Puede emitir certificados de servidor para el nombre DNS interno de ClinicSign, con qué vigencia y con qué proceso?
- [ ] ¿Gestionan las tablets mediante MDM y pueden recibir una raíz nueva? (requisito de despliegue del plan).
- [ ] Nombre DNS definitivo del servicio.

## Decisión

**Aceptada el 2026-11-29 por obonetm**.

1. **Por defecto, el certificado TLS del servidor lo emite la CA corporativa del hospital (AD CS)** cuando existe; tablets y PC gestionados ya confían en ella.
2. **Si el hospital no tiene CA corporativa, se usa una CA propia del sistema (step-ca)** con emisión y renovación automática por ACME (perfil `pki`, T-06.2); su raíz se distribuye por MDM.
3. En ninguno de los dos casos se admite un certificado autofirmado en producción.

## Consecuencias

- Aceptar A: T-06.2 (ACME/step-ca) puede descartarse; T-06.1 (certificados configurables) y T-06.5 (alertas) siguen siendo necesarias; el procedimiento de renovación va a la guía de IT.
- Aceptar B: se ejecuta T-06.2 y se documenta la exportación de la raíz para MDM.
- T-06.1 no depende del ADR según el backlog, porque solo hace configurable el certificado.

## Referencias

- `setup-install.sh:185-195`, `nginx-proxy.conf:30-56`
- `docs/PLAN_REMEDIACION.md` (PD-06, T-06.1 a T-06.5)
