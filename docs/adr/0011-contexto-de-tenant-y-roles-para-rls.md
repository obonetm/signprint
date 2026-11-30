# ADR-0011: Contexto de tenant por consulta y roles de PostgreSQL para la RLS

- **Estado:** aceptada
- **Fecha de la propuesta:** 2026-11-29
- **Fecha de la decisión:** 2026-11-29
- **Quién decide:** IT (responsable técnico del producto)
- **Tareas que bloquea:** T-02.3a, T-02.3b, T-02.3c

## Contexto y problema

PD-02 ya usa PostgreSQL 16 (PR #29). T-02.3 pide activar Row-Level Security con la política
`tenant_id = current_setting('app.tenant_id')` y, en el backend, «un middleware que, tras autenticar, envuelva la
petición en `prisma.$transaction` y ejecute `SET LOCAL app.tenant_id`».

Con el código actual, envolver la petición entera en una transacción interactiva tiene tres problemas:

1. **Duración.** Muchas peticiones llaman al motor PDF y a la TSA (segundos) o reciben subidas. Las transacciones
   interactivas de Prisma caducan a los 5 s por defecto, y una transacción abierta tanto tiempo bloquea filas
   (la cadena de auditoría, los documentos) y retiene una conexión del pool por petición.
2. **Contexto fuera de HTTP.** Socket.io, el cron, los trabajadores (sellado pendiente, webhooks) y las tareas de
   arranque no pasan por ese middleware (reconocimiento de T-02.0, §5; retirado, en `git show 949a08c:docs/archivo/pd-02-recon.md`).
3. **Rol de conexión.** Hoy el backend se conecta con el superusuario del contenedor (`clinicsign`), y un superusuario
   se salta la RLS aunque esté forzada (`FORCE ROW LEVEL SECURITY`).

La extensión de Prisma `backend/src/lib/tenant-filter.ts` ya lleva el departamento en AsyncLocalStorage
(`tenant-context.ts`) y lo añade al `where`. Solo hay 5 transacciones interactivas en el código.

## Factores de decisión

- Una consulta sin contexto debe fallar en la base de datos, no devolver datos de todos los departamentos.
- Sin transacciones largas ni conexiones retenidas mientras se espera al motor o a la TSA.
- Mismo mecanismo para HTTP, `/api/v1`, Socket.io, cron y trabajadores.
- El proceso del backend no debe tener credenciales capaces de saltarse la RLS.

## Opciones consideradas

### Opción A: una transacción interactiva por petición (lo que dice el plan)
- A favor: `SET LOCAL` una sola vez por petición.
- En contra: los tres problemas de arriba; habría que subir el timeout de Prisma y el tamaño del pool, y aun así no
  cubre Socket.io, el cron ni los trabajadores.

### Opción B: contexto por consulta con una extensión de Prisma Client (recomendada)
- Cada consulta de un modelo se ejecuta como una transacción corta en lote:
  `SELECT set_config('app.tenant_id', $1, true)`, `SET LOCAL ROLE app_user` y la consulta. Es el patrón de RLS que
  publica Prisma para extensiones de cliente.
- Las 5 transacciones interactivas fijan el mismo contexto en su primera sentencia, mediante un `$transaction`
  propio del cliente extendido.
- El contexto lo fija AsyncLocalStorage: el middleware tras autenticar, `/api/v1` tras validar la API key, Socket.io
  por evento, y el cron y los trabajadores con `runAsTenant(id, fn)` departamento a departamento.
- Las operaciones globales (SuperAdmin, búsquedas previas a autenticar, la parte de listado de los trabajos globales)
  usan `runAsSystem(motivo, fn)`, que hace `SET LOCAL ROLE app_superadmin` y deja rastro en el log.
- A favor: transacciones de milisegundos, sin conexiones retenidas, el mismo mecanismo en todas partes.
- En contra: 2 sentencias más por consulta (en la misma ida y vuelta del lote); cada llamada global queda marcada en el
  código y hay que revisarla (unas 30 según el inventario).

### Opción C: solo la extensión actual (filtro en la aplicación), sin RLS
- En contra: es lo que hay hoy; no cumple PD-02.

## Roles de PostgreSQL (común a A y B)

| Rol | LOGIN | Para qué |
| --- | --- | --- |
| `app_migrator` | Sí, superusuario del contenedor (`POSTGRES_USER`) | Solo migraciones y semilla, en un servicio de un solo uso (`db-migrate`) con el secreto `db_password`. El backend en ejecución no tiene ese secreto. |
| `clinicsign_app` | Sí, secreto nuevo `db_app_password`, `NOINHERIT` | La conexión del backend. Sin privilegios propios: si no hace `SET ROLE`, cualquier consulta da «permission denied». |
| `app_user` | No | Lectura y escritura con las políticas por departamento (`app.tenant_id`); sin `BYPASSRLS`. |
| `app_superadmin` | No | Lectura y escritura con la política «todas las filas»; sin `BYPASSRLS`, para que se pueda auditar. |

Políticas: `ENABLE` y `FORCE ROW LEVEL SECURITY` en las 13 tablas con `tenantId`, más `Tenant` (solo su propia fila)
y `TemplateRule` (a través de su plantilla). `SuperAdmin` y `GlobalTemplate` solo para `app_superadmin`. Sin
`app.tenant_id`, `current_setting('app.tenant_id', true)` vale NULL y la política no devuelve filas.

## Recomendación

Opción B con la tabla de roles. Cambia la letra del plan (la transacción por petición) pero no su objetivo.

## Información que falta para decidir

- [x] Confirmar que se acepta un servicio `db-migrate` de un solo uso en docker-compose y un secreto más
      (`db_app_password`).
- [x] Confirmar que `app_superadmin` sigue sujeto a RLS con una política «todas las filas», en lugar de tener
      `BYPASSRLS`.

## Decisión

Opción B, con la tabla de roles (decisión del usuario, responsable del producto, en la sesión del 2026-11-29). Se aceptan el servicio `db-migrate` de un solo uso, el secreto `db_app_password` y que `app_superadmin` siga sujeto a RLS con una política «todas las filas», sin `BYPASSRLS`.

## Consecuencias

- Cada consulta de un modelo lleva su contexto; una consulta sin contexto la rechaza PostgreSQL («permission denied»).
- El código global se marca con `runAsSystem(motivo, fn)` y el de un departamento concreto fuera de HTTP con `runAsTenant(id, fn)`.
- Los tests preparan datos con un cliente administrador (sin RLS) y ejecutan la aplicación como `clinicsign_app`, igual que en producción.
