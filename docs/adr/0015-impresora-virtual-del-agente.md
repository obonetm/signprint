# ADR-0015: Impresora virtual con guardado automático para el agente Windows

- **Estado:** propuesta
- **Fecha de la propuesta:** 2026-11-29
- **Quién decide:** dirección técnica del producto, con IT del hospital (licencias y política de controladores).
  **Requiere decisión humana: hay licencias y AGPL de por medio.**
- **Tareas que bloquea:** la parte de impresora virtual de T-05.4b (el resto del MSI no depende de este ADR).

## Contexto y problema

El flujo es «imprimir a una carpeta»: el profesional elige la impresora «Firma en tablet – {departamento}» y el PDF
aparece en la carpeta que vigila el agente, sin diálogos y sin mezclar documentos de pacientes distintos. El plan
(PD-05) propone PDF24 o Bullzip en despliegue silencioso, o un puerto local con controlador PostScript + Ghostscript.

Restricciones comprobadas:

- «Microsoft Print To PDF» **no sirve**: pide el nombre del archivo o, con un puerto de archivo, sobrescribe siempre el
  mismo PDF (riesgo de perder o mezclar documentos clínicos).
- **Ghostscript es AGPL**: según AGENTS.md una dependencia AGPL/GPL nueva exige ADR (y esta cambiaría la licencia
  efectiva del paquete del agente).
- Bullzip (versión gratuita) y PDF24 tienen condiciones de uso comercial y de redistribución que **no he podido
  verificar aquí**; hay que leer su licencia vigente.

## Opciones consideradas

1. **PDF24 Creator** con perfil silencioso (guardado automático en una carpeta con nombre único).
2. **Bullzip PDF Printer** (la gratuita es solo para uso no comercial; la comercial es de pago).
3. **Controlador PostScript + Ghostscript** (puerto a archivo y conversión): AGPL; exige ADR de licencia.
4. **Controlador comercial** con licencia de redistribución (de pago).
5. **Monitor de puertos propio**: máxima integración, pero es código de controlador de Windows (firma, mantenimiento).

## Recomendación

Decidir tras revisar las licencias con asesoría jurídica y probar la opción elegida en el PC del piloto. Hasta entonces,
el MSI **no instala ninguna impresora**.

## Decisión

Pendiente.

## Consecuencias

- Mientras tanto: `windows-agent/installer/install-printer.ps1` solo crea la cola «Firma en tablet - {departamento}»
  sobre un controlador y un puerto que IT ya haya instalado y configurado; no instala controladores. El MSI incluye el
  script pero no lo ejecuta.
- Cuando se decida, T-05.4b se completa con la instalación silenciosa del controlador elegido y su perfil de guardado en
  `SPOOL_DIR` (por defecto `C:\ProgramData\ClinicalPrintSign\spool`).
- Si se elige una opción con licencia de pago o restricciones, hay que reflejarlo en `docs/LICENCIAS.md`.

## Referencias

- `docs/PLAN_REMEDIACION.md` (PD-05, T-05.4b), ADR-0005, `windows-agent/installer/install-printer.ps1`
