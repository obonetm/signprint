# ADR-0018: El SuperAdmin es el IT del hospital, un solo rol «profesional» que firma y una sola pantalla en la tablet

- **Estado:** aceptada
- **Fecha de la propuesta:** 2026-11-30
- **Fecha de la decisión:** 2026-11-30
- **Quién decide:** Responsable del producto (obonetm).
- **Modifica:** el reparto de actores de `docs/contracts/estados-documento.md` (ADR-0009: «IT» pasa a ser el SuperAdmin)
  y los roles de la aplicación (`ROLES` en `backend/src/constants.ts`). No cambia la RLS del ADR-0011.

## Contexto y problema

Hoy hay tres niveles de acceso: **SuperAdmin** (instalación, panel global), **IT por departamento** (administra su
departamento desde la tablet) y **profesionales** (`doctor`, `nurse`, `administrative`), de los que solo médico y
enfermero firman. La interfaz cambia según el rol: IT ve la administración (`AppLayout`) y el resto, el «kiosco»
(`KioskLayout`).

No responde a cómo trabaja el hospital:

1. **No hay IT en cada departamento.** El servicio de informática es uno para todo el hospital: es el SuperAdmin. Para
   administrar un departamento hoy tiene que «suplantarlo», y entonces ve la pantalla de IT, lo que confunde.
2. **Todos los profesionales firman.** El rol `administrative` no puede firmar aunque en la práctica sí lo hace, y la
   distinción médico/enfermero no cambia ningún permiso.
3. **La tablet mezcla dos productos:** la administración (plantillas, usuarios, auditoría, certificados) y la bandeja de
   firma. La administración es trabajo de despacho, con un PC; en la tablet sobra.

## Decisión propuesta

Decidido por el responsable del producto en la sesión del 2026-11-30, en las tres preguntas:

1. **Solo el SuperAdmin administra.** Desaparece el rol `IT` de los usuarios de departamento. Todo lo que hoy hace IT
   (profesionales y PIN, plantillas, tablets, agentes de impresión, documentos con error, auditoría, certificados,
   contraseña del departamento) lo hace el SuperAdmin desde su panel, **eligiendo el departamento de una lista** en lugar
   de «suplantarlo». Técnicamente se mantiene el mecanismo actual (cabecera `X-Impersonate-Tenant-Id`, comprobación en
   el servidor y un evento de auditoría por acceso), pero deja de presentarse como suplantación.
2. **Un solo rol de firma: `professional`.** `doctor`, `nurse` y `administrative` se funden en él y todos firman. La
   categoría queda como campo **obligatorio** del usuario (`category`), con tres valores: **médico, enfermero o
   administrativo** (`doctor`, `nurse`, `administrative`). Aparece en la hoja de evidencias y en las listas, pero no da
   ni quita permisos. Cada profesional pertenece a **un solo departamento** (`User.tenantId`, como hoy) y solo ve y
   firma los documentos de ese departamento; el SuperAdmin lo da de alta eligiendo departamento y categoría.
3. **Una sola pantalla en la tablet.** La tablet solo tiene la del profesional: bandeja, firma con el paciente y
   revocación. Desaparece la palabra «kiosco» de la interfaz. El acceso de SuperAdmin sigue en la misma URL, pensado para
   usarse desde un PC.

4. **Varias cuentas SuperAdmin, todas iguales** (añadido el 2026-11-30). Cada técnico de informática tiene su cuenta,
   con su nombre, su contraseña y su verificación en dos pasos. Cualquier SuperAdmin puede crear, desactivar y
   restablecer (contraseña y verificación en dos pasos) a los demás, **nunca a sí mismo**, y no se puede desactivar la
   última cuenta activa. La cuenta creada en `/setup` no tiene privilegios especiales. Todo queda en la auditoría global
   con el nombre de quien lo hizo.

### Lo que cambia en el contrato de estados (ADR-0009)

Donde `docs/contracts/estados-documento.md` dice «IT» como actor (anular, reintentar el sellado, identificación manual,
reabrir un documento de otro), pasa a ser **el SuperAdmin**. El actor «profesional» no cambia. El enum de actores del
código (`actorForRole`) ya trata al SuperAdmin que actúa sobre un departamento como IT: se renombra, sin cambiar las
transiciones.

### Migración de instalaciones existentes

Una migración reversible:

- Usuarios `doctor` y `nurse`: rol `professional`, con `category` = `doctor` / `nurse`.
- Usuarios `administrative`: rol `professional`, `category` = `administrative` (empiezan a poder firmar).
- Usuarios `IT`: se **desactivan** (no se borran: su autoría en la auditoría y en las firmas se conserva). La migración
  lo deja escrito en la auditoría de cada departamento y la guía de IT pide revisarlo antes de actualizar.
- Los JWT emitidos con los roles antiguos dejan de valer al actualizar (los profesionales vuelven a poner su PIN).

## Consecuencias

- **Responsabilidad individual.** Con una sola cuenta compartida la auditoría no distinguiría quién hizo cada cosa (ENS:
  trazabilidad individual, op.acc.1 y op.exp.8). Por eso hay **una cuenta SuperAdmin por técnico** (punto 4).
- **Menos superficie en la tablet:** sin vistas de administración, una tablet robada o una sesión abierta no dan acceso
  a usuarios, auditoría ni certificados.
- **Las PR abiertas #80 y #81** (panel de SuperAdmin) tocan las mismas pantallas: este cambio se implementa después de
  fusionarlas, en una rama aparte.
- **Tests:** muchos tests del backend crean usuarios `IT`, `nurse` o `doctor`; se adaptan a los roles nuevos sin quitar
  ninguna comprobación (las de «IT puede / profesional no puede» pasan a «SuperAdmin puede / profesional no puede»).
- **Documentación:** README, guía de IT, `DESARROLLO.md`, `../README.md#funcionalidades` y el contrato de estados.

## Alternativas descartadas

- **Un SuperAdmin principal que gestiona al resto:** descartado; todas las cuentas son iguales (punto 4).
- **Supervisor de departamento** (gestiona el personal de su planta y además firma): no se necesita ahora; se puede
  añadir más adelante como permiso sobre el rol `professional`.
- **Mantener los roles médico/enfermero/administrativo con permiso de firma para todos:** conserva una distinción que no
  cambia ningún permiso y complica la administración.

## Decisión

Aceptada tal cual por el responsable del producto (obonetm) el 2026-11-30. El mismo día añadió el punto 4 (varias cuentas SuperAdmin, todas iguales) y confirmó que los usuarios IT existentes se desactivan, no se borran.
