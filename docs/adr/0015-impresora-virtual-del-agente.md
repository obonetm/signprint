# ADR-0015: Impresora virtual con guardado automático para el agente Windows

- **Estado:** aceptada (2026-11-29): bioPDF (versión comercial de Bullzip) con licencia de cada hospital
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

Decidida por obonetm (responsable del producto) el 2026-11-29: **bioPDF**, la versión comercial de Bullzip PDF Printer
(variante de la opción 2), con estas condiciones:

- **Licencia del hospital, no de ClinicSign.** La versión gratuita de Bullzip solo admite uso comercial hasta 10 usuarios y
  su redistribución junto con otro software exige una licencia aparte. Cada hospital compra su licencia de bioPDF y su IT la
  instala (GPO o Intune). ClinicSign **no redistribuye** bioPDF ni Ghostscript.
- **Nuestro MSI no instala la impresora.** Solo comprueba si bioPDF está instalado y, si lo está, crea o configura la cola
  «Firma en tablet - {departamento}» con guardado automático y sin diálogos en `SPOOL_DIR`, con nombre de archivo único.
  Si no está, el MSI termina igual y avisa en el registro de instalación; la guía de despliegue lo indica como requisito.
- **Ghostscript:** bioPDF depende de Ghostscript (licencia GNU). Lo instala el hospital como parte de bioPDF, no ClinicSign,
  así que no es una dependencia del producto ni cambia la licencia del paquete del agente. Si algún día ClinicSign tuviera que
  distribuirlo, haría falta un ADR nuevo.

Antes de dar T-05.4b por cerrada hay que comprobar, con la documentación vigente de bioPDF, el formato de su configuración
de guardado automático y probarlo en el PC del piloto.

## Consecuencias

- Mientras tanto: `windows-agent/installer/install-printer.ps1` solo crea la cola «Firma en tablet - {departamento}»
  sobre un controlador y un puerto que IT ya haya instalado y configurado; no instala controladores. El MSI incluye el
  script pero no lo ejecuta.
- Cuando se decida, T-05.4b se completa con la instalación silenciosa del controlador elegido y su perfil de guardado en
  `SPOOL_DIR` (por defecto `C:\ProgramData\ClinicalPrintSign\spool`).
- Si se elige una opción con licencia de pago o restricciones, hay que reflejarlo en `docs/LICENCIAS.md`.

## Referencias

- `docs/PLAN_REMEDIACION.md` (PD-05, T-05.4b), ADR-0005, `windows-agent/installer/install-printer.ps1`
