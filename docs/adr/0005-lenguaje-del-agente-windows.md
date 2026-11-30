# ADR-0005: Lenguaje y empaquetado del agente Windows (Node SEA, Go o .NET)

- **Estado:** aceptada. El ADR-0018 retira la actualización automática (T-05.5b): IT despliega cada versión del MSI
- **Fecha de la propuesta:** 2026-11-28
- **Fecha de la decisión:** 2026-11-29
- **Quién decide:** dirección técnica del producto, con IT del hospital (política de antivirus, GPO e Intune). **Requiere validación humana.**
- **Tareas que bloquea:** T-05.4 (empaquetado como servicio): T-05.4a, T-05.4b, T-05.4c y T-05.4d. T-05.5b (actualizador) depende de T-05.4a.

## Contexto y problema

El agente que vigila la carpeta de impresión y sube PDF al backend es hoy Node.js:

- `windows-agent/agent.js` (330 líneas) y `windows-agent/agent-lib.js`; dependencias `axios`, `chokidar`, `form-data`, `winston` (`windows-agent/package.json`); `engines.node >= 22.12`.
- El ejecutable se genera con **`@yao-pkg/pkg`** (`package.json:11`, `build:exe`: `pkg . --targets node22-win-x64`), no con Node SEA. El plan, en cambio, da por hecho «Node SEA» (T-05.4, T-05.4a). Ver discrepancia.
- No hay servicio de Windows, MSI, impresora virtual ni actualización firmada (PD-05).

Hay que fijar la tecnología antes de construir servicio y MSI (WinSW/node-windows, WiX), porque cambia el repositorio, la CI (runner Windows, T-05.4c), el firmado de código y la actualización.

## Factores de decisión

- Tamaño del binario y tasa de falsos positivos del antivirus del hospital (los binarios empaquetados de Node son un caso conocido de alertas).
- Reutilización del código actual y de sus tests (`windows-agent/test/agent-lib.test.js`).
- Mantenimiento: competencias del equipo, actualizaciones de seguridad del runtime.
- Soporte de servicio nativo, mTLS con certificado de equipo (T-05.1/T-05.2) y almacén de certificados de Windows.
- Estado de `pkg`: `@yao-pkg/pkg` es un fork comunitario; el proyecto original está archivado (**comprobarlo**).

## Opciones consideradas

### Opción A: Node SEA (ejecutable único de Node.js)
- A favor: reutiliza el código y los tests; coste mínimo a corto plazo; SEA es la vía oficial de Node.
- En contra: binario grande (incluye el runtime de Node); posibles falsos positivos de antivirus; SEA sigue marcado como funcionalidad en desarrollo (**verificar el estado en la versión LTS elegida**). La alternativa ya presente en el repositorio es `@yao-pkg/pkg`.

### Opción B: Go
- A favor: binario nativo pequeño, un solo archivo, buen soporte de servicios Windows.
- En contra: reescritura completa y nuevos tests; un lenguaje más en el repositorio y en CI.

### Opción C: .NET
- A favor: integración nativa con Windows (servicio, instalador, almacén de certificados), buena aceptación en hospitales con GPO/Intune; ya hay un SDK .NET en `sdk/` (comprobar).
- En contra: reescritura; runtime o publicación autocontenida (tamaño).

## Recomendación del plan

Node SEA a corto plazo; Go si pesa el tamaño o el antivirus. Recomendación, no decisión.

## Información que falta para decidir

- [ ] Prueba real: empaquetar el agente actual (SEA y `pkg`) y pasarlo por el antivirus/EDR del hospital piloto (IT). Medir tamaño del binario.
- [ ] Estado de soporte de Node SEA en la versión de Node usada (22.x) y de `@yao-pkg/pkg`.
- [ ] Capacidades del equipo de desarrollo en Go o .NET.
- [ ] Requisitos de IT del hospital: GPO o Intune, firma de código obligatoria (H-07), AppLocker/WDAC.
- [ ] Decidir si se mantiene `pkg` como paso intermedio (ya funciona) en lugar de SEA.

## Decisión

**Aceptada el 2026-11-29 por obonetm**.

1. **El agente sigue en Node.** Se conserva el código actual, empaquetado como ejecutable único (hoy `@yao-pkg/pkg`; Node SEA si conviene) e instalado como servicio de Windows (WinSW) con un MSI hecho con WiX.
2. No se reescribe en .NET ni en Go. Se revisa si el tamaño del ejecutable o los falsos positivos del antivirus dan problemas en un cliente.

## Consecuencias

- Aceptar A: T-05.4a se ajusta al empaquetador elegido (SEA o `pkg`); el resto del plan de PD-05 no cambia.
- Aceptar B o C: T-05.3 (subida robusta) y las pruebas del agente deberían reescribirse; sube el esfuerzo de PD-05 y se alarga la fase 1.
- Cualquier opción: se debe actualizar la documentación del agente y `docs/IT_DEPLOYMENT_GUIDE.md`.

## Referencias

- `windows-agent/package.json`, `windows-agent/agent.js`, `windows-agent/agent-lib.js`
- `docker-compose.yml` (volumen `./windows-agent/bin:/app/downloads`)
- `docs/PLAN_REMEDIACION.md` (PD-05, T-05.4a a T-05.4d, H-07)
