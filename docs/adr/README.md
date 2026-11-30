# Registro de decisiones de arquitectura (ADR)

Formato MADR en castellano (plantilla: [0000-plantilla.md](archivo/0000-plantilla.md)). Un ADR recoge una decisión **difícil de revertir**: criptografía, contratos, modelo de datos, seguridad, cumplimiento o licencias. Lo demás se explica en el commit o en la PR.

## Ciclo de estados

```
propuesta ──► aceptada ──► sustituida (por un ADR posterior)
         └──► rechazada
```

- **propuesta**: redactada a partir del código y de lo pendiente. Incluye una recomendación, pero **no es una decisión**.
- **aceptada / rechazada**: **solo las cambia el responsable del producto**, rellenando «Fecha de la decisión» y «Decisión» en el propio ADR y fusionando el PR.
- **sustituida**: un ADR nuevo reemplaza a uno aceptado; el antiguo se marca «sustituida por ADR-NNNN».

## Reglas

- Una tarea que depende de un ADR que no está `aceptada` está **bloqueada** hasta que se decida.
- Los contratos de `docs/contracts/` (incluida la máquina de estados) no se cambian sin un ADR `aceptada`.
- Si el código real contradice un ADR, se para y se pregunta; no se «arregla» el ADR.

## Índice

| ADR | Título | Estado | Decide | Bloquea |
| --- | --- | --- | --- | --- |
| [0001](0001-algoritmo-sobre-biometrico.md) | Algoritmo del sobre biométrico | aceptada | DPD + IT (con la dirección técnica) | T-01.2a (plan: T-01.2) |
| [0002](0002-proveedor-tsa-cualificada.md) | Proveedor de TSA cualificada | aceptada (punto 2 modificado por el ADR-0017) | Dirección + IT | T-03.2 (a, b y c) |
| [0003](0003-certificado-de-sello.md) | Certificado de sello: .p12 o HSM/PKCS#11 | aceptada (modificada: solo .p12; punto 2 modificado por el ADR-0019) | IT + Dirección | T-03.5 (descartada) |
| [0004](0004-ca-del-tls.md) | CA del TLS | aceptada (2026-11-29) | IT | T-06.2 |
| [0005](0005-lenguaje-del-agente-windows.md) | Lenguaje del agente Windows | aceptada (2026-11-29) | Dirección técnica + IT | T-05.4 (a, b, c, d) |
| [0007](0007-alta-disponibilidad.md) | Alta disponibilidad | aceptada (2026-11-29) | Dirección + IT | T-02.6 |
| [0008](0008-licencia-pymupdf.md) | Licencia de PyMuPDF (AGPL-3.0) | aceptada (2026-11-29): sustituir | Dirección (con asesoría jurídica) | Todo el motor PDF |
| [0009](0009-maquina-de-estados-estado-real.md) | Máquina de estados del documento: estado real y decisiones del issue #11 | aceptada (2026-11-28) | El usuario (responsable del producto), issue #11 | T-00.6 |
| [0010](0010-estados-de-sellado.md) | Estados de sellado pendiente y error de sellado | aceptada (2026-11-29) | Responsable del producto | T-03.2, T-03.4 |
| [0011](0011-contexto-de-tenant-y-roles-para-rls.md) | Contexto de tenant por consulta y roles de PostgreSQL para la RLS | aceptada (2026-11-29): opción B | IT | T-02.3a, T-02.3b, T-02.3c |
| [0012](0012-archivado-wal-con-pgbackrest.md) | Archivado continuo de WAL con pgBackRest para recuperar a un instante | aceptada (2026-11-29): opción A, pgBackRest | IT | T-02.5b |
| [0013](archivo/0013-eventos-de-auditoria-de-agentes.md) | Tres eventos de auditoría nuevos para los agentes Windows | sustituida por ADR-0019 | IT | T-05.1 |
| [0014](archivo/0014-clave-privada-del-agente.md) | Dónde guarda el agente Windows la clave privada de su certificado | sustituida por ADR-0019 | obonetm | T-05.4, T-05.5b |
| [0015](0015-impresora-virtual-del-agente.md) | Impresora virtual con guardado automático para el agente Windows | aceptada (2026-11-29): bioPDF con licencia del hospital | Dirección técnica + IT | T-05.4b (impresora) |
| [0016](0016-cola-offline-sellada-para-el-servidor.md) | Cola de firmas sin conexión sellada para el servidor | aceptada (2026-11-30): opción B, ventana de 12 h | obonetm | T-07.1 a T-07.3, T-07.5 |
| [0017](0017-tsa-configurable-desde-la-pantalla.md) | TSA configurable desde la pantalla de la instalación, con credenciales y raíces | aceptada (2026-11-30) | Responsable del producto | T-03.7 (a, b, c, d) |
| [0018](0018-superadmin-unico-administrador-y-rol-profesional.md) | El SuperAdmin es el IT del hospital, un solo rol «profesional» que firma y una sola pantalla en la tablet | aceptada (2026-11-30) | Responsable del producto | Roles y pantallas |
| [0019](0019-certificado-unico-y-agente-simplificado.md) | Un único certificado de sello del hospital y un agente Windows sin certificado propio | aceptada (2026-11-30) | Responsable del producto | — |
| [0020](0020-auditoria-anclada-fuera-del-servidor.md) | Auditoría anclada fuera del servidor: solo inserción, anclas Merkle selladas por la TSA, syslog con TLS y exportación verificable | aceptada (2026-11-30) | Responsable del producto | T-08.1 a T-08.5 |

El número 0006 no se reutiliza: era el ADR del conector HIS, retirado el 2026-11-29; su decisión está abajo.

Los ADR hasta el 0017 citan `docs/PLAN_REMEDIACION.md`, retirado el 2026-11-30: lo pendiente está ahora en
[`docs/PENDIENTES.md`](../PENDIENTES.md), sus Anexos A y B en [`docs/contracts/`](../contracts/README.md), el Anexo C en
`backend/src/config-schema.ts`, `python-pdf-engine/settings.py` y `.env.example`, y los objetivos no funcionales en
[`docs/DESARROLLO.md`](../DESARROLLO.md). Los identificadores PD-xx y T-xx.y del plan siguen en el historial de git.

## Decisiones sin ADR

### Integración con el HIS (2026-11-29)

1. **De momento no se ofrece integración con el HIS a ningún cliente**, así que no se construye ningún conector.
2. **Cuando un cliente lo necesite:** primero la bandeja de salida (outbox) genérica, que generaliza la cola de webhooks
   actual, y el conector de carpeta; después FHIR o HL7 v2 según el HIS de ese cliente.
3. La entrada para integraciones sigue siendo la API v1 actual (`POST /api/v1/documents` con clave Bearer por
   departamento, OpenAPI y SDK).

### Otras (2026-11-29)

| Asunto | Decisión | Afecta a |
| --- | --- | --- |
| Origen de las claves públicas biométricas | La BD por departamento (no un Docker secret) | T-01.1 |
| Shamir implementado a mano | Sustituirlo por una librería auditada | T-01.4 |
| Modo standalone (sin Docker) | Retirado al pasar a PostgreSQL | T-02.1 |
| API de entrada del HIS | Se mantiene `/api/v1/documents` y se amplía con episodio y tipo documental | T-04.3 |
| Confirmación del paciente en la tablet | Activable desde el panel de IT, nunca fija en el código | T-04.4 |
| Firmas pendientes al cerrar sesión | Se conservan selladas para el servidor y se envían al volver la red (ADR-0016) | T-07.1 |
| Alcance del modo offline | Solo encolar firmas; no se descargan documentos | T-07.2 |
| Significado de «purgar» | Anonimizar conservando la cadena, como hoy | T-10.1 |
| Raíces Merkle de la auditoría | Una por departamento | T-08.2 |

