# Registro de decisiones de arquitectura (ADR)

Formato MADR en castellano (plantilla: [0000-plantilla.md](0000-plantilla.md)). Un ADR recoge una decisión que condiciona el diseño, la seguridad o el cumplimiento, con sus opciones y consecuencias.

## Ciclo de estados

```
propuesta ──► aceptada ──► sustituida (por un ADR posterior)
         └──► rechazada
```

- **propuesta**: la redacta un agente (`docs-compliance`) a partir del plan y del código. Incluye una recomendación, pero **no es una decisión**.
- **aceptada / rechazada**: **solo las cambia una persona** (tarea H-03 del plan), rellenando «Fecha de la decisión» y «Decisión» en el propio ADR y fusionando el PR. Ningún agente cambia estos estados ni fusiona PR.
- **sustituida**: un ADR nuevo reemplaza a uno aceptado; el antiguo se marca «sustituida por ADR-NNNN».

## Reglas para agentes

- Una tarea que depende de un ADR que no está `aceptada` está **bloqueada** (AGENTS.md): se documenta en el diario y se abre un issue `necesita-humano`.
- Los contratos de `docs/contracts/` y el Anexo A del plan no se cambian sin un ADR `aceptada`.
- Si el código real contradice un ADR, se para y se pregunta; no se «arregla» el ADR.

## Índice

| ADR | Título | Estado | Decide | Bloquea |
| --- | --- | --- | --- | --- |
| [0001](0001-algoritmo-sobre-biometrico.md) | Algoritmo del sobre biométrico | propuesta | DPD + IT (con la dirección técnica) | T-01.2a (plan: T-01.2) |
| [0002](0002-proveedor-tsa-cualificada.md) | Proveedor de TSA cualificada | propuesta | Dirección + IT | T-03.2 (a, b y c) |
| [0003](0003-certificado-de-sello.md) | Certificado de sello: .p12 o HSM/PKCS#11 | propuesta | IT + Dirección | T-03.5 |
| [0004](0004-ca-del-tls.md) | CA del TLS | propuesta | IT | T-06.2 (el plan dice T-06.1) |
| [0005](0005-lenguaje-del-agente-windows.md) | Lenguaje del agente Windows | propuesta | Dirección técnica + IT | T-05.4 (a, b, c, d) |
| [0006](0006-conector-his-inicial.md) | Conector HIS inicial | propuesta | IT del hospital + Dirección | T-04.5c, T-04.5d |
| [0007](0007-alta-disponibilidad.md) | Alta disponibilidad | propuesta | Dirección + IT | T-02.6 |
| [0008](0008-licencia-pymupdf.md) | Licencia de PyMuPDF (AGPL-3.0) | propuesta | Dirección (con asesoría jurídica) | Todo el motor PDF |
| [0009](0009-maquina-de-estados-estado-real.md) | Máquina de estados del documento: estado real y decisiones del issue #11 | aceptada (2026-11-28) | El usuario (responsable del producto), issue #11 | T-00.6 |

Fuente de la lista y del orden: tabla «Decisiones pendientes y riesgos» de [../PLAN_REMEDIACION.md](../PLAN_REMEDIACION.md). Fecha de redacción de todos los ADR: 2026-11-28.

Nota: la columna «Bloquea» sigue el plan; en el backlog (`docs/agents/BACKLOG.md`) varias de esas dependencias no figuran todavía como «ADR-000X» (ver las discrepancias de cada ADR). Corregirlo es cosa del orquestador.
