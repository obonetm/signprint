# Guía de despliegue silencioso del agente Windows (GPO e Intune)

> **Estado: sin verificar en un PC real.** El MSI, WinSW y las acciones personalizadas se escribieron sin acceso a Windows
> con WiX ni a un servicio de WinSW: pruebe todo en un PC piloto antes de desplegar. Lo que sí se probó en Windows de
> desarrollo: las ACL con `icacls`, la validación de parámetros de `configure.ps1` y los tests del agente. La impresora virtual usa **bioPDF con licencia del hospital** (ADR-0015, aceptado): su configuración se
> escribió según la documentación de bioPDF pero **no se ha probado con bioPDF instalado**.

## Qué instala el MSI

- `C:\Program Files\ClinicSign Agent\`: `windows-agent.exe`, el servicio de Windows **ClinicSignAgent** (WinSW), los
  scripts de configuración y el `.env` con el servidor, el departamento (`TENANT_ID`) y la clave del agente (`AGENT_KEY`).
  El `.env` solo lo leen SYSTEM, la cuenta del servicio y los administradores.
- La carpeta de impresión (`C:\ProgramData\ClinicalPrintSign\spool` por defecto) la escribe la cola de impresión y la
  lee el agente.
- El agente se identifica con la **clave del agente de su departamento** sobre HTTPS (ADR-0018): no hay certificado por
  equipo ni registro.

## Requisito previo del hospital: bioPDF (impresora virtual)

El flujo es «imprimir a una carpeta»: el profesional elige la impresora «Firma en tablet - {departamento}» y el PDF aparece,
sin diálogos y con nombre único, en la carpeta que vigila el agente. Esa impresora usa **bioPDF** (la versión comercial de
Bullzip PDF Printer) y su **licencia es del hospital**: ClinicSign **no la incluye, no la instala ni redistribuye bioPDF ni
Ghostscript** (ADR-0015). La versión gratuita de Bullzip solo cubre el uso comercial hasta 10 usuarios; compruebe la
licencia vigente antes de comprar.

1. IT compra la licencia de bioPDF y **la despliega en los PC antes del MSI**, por GPO o Intune, con su instalador (consulte
   en la documentación de bioPDF las opciones de instalación desatendida: este proyecto no las ha verificado). bioPDF instala
   la impresora «PDF Writer - bioPDF»; Ghostscript va con bioPDF y lo instala el hospital como parte de él.
2. Al instalar el MSI con la propiedad `DEPARTMENT`, el MSI **detecta** esa impresora y crea la cola «Firma en tablet -
   {DEPARTMENT}» con su mismo controlador y puerto, y le escribe un `global.ini` de guardado automático (formato de la
   documentación de bioPDF: `Output=<SPOOL_DIR>\<basedocname>_<guid>.pdf`, `ShowSettings=never`, `ShowSaveAs=never`, sin
   avisos de sobrescritura). El archivo va en `C:\ProgramData\PDF Writer\Firma en tablet - {DEPARTMENT}\global.ini`.
3. **Si bioPDF no está instalado, el MSI no falla**: no crea la impresora y deja el código de salida 3 en el registro
   (`/l*v`: «CustomAction ConfigurePrinter returned actual error code 3»). Instale bioPDF y repita en ese PC, como
   administrador: `"C:\Program Files\ClinicSign Agent\windows-agent.exe" --configure-printer --department "Urgencias"`.
4. **Sin verificar con bioPDF real** (pruébelo en el PC piloto antes de desplegar): que la cola nueva lea el `global.ini` de
   su propio nombre y el nombre exacto de la impresora base. Compruébelo con
   `"C:\Program Files\bioPDF\PDF Writer\gui.exe" printer="Firma en tablet - Urgencias" info` (muestra las rutas de
   configuración que usa) e imprimiendo un documento: debe aparecer un PDF `<nombre>_<guid>.pdf` en `SPOOL_DIR` sin diálogos.
   Si el nombre de la impresora base es otro, use `--base-printer "<nombre>"`.

El nombre del PDF conserva el del documento que se imprime (lo usan las reglas de plantilla por palabra clave): si ese nombre
puede llevar datos del paciente, limpie las carpetas del puesto según la política del centro.

## Antes de desplegar

1. IT genera la **clave del agente** del departamento en el panel (Configuración → Integraciones → «Clave del agente de
   impresión»). Se muestra una sola vez; en el mismo recuadro aparece el **ID del departamento** (`TENANT_ID`). La misma
   clave sirve para todos los PC del departamento.
2. Copie la CA del hospital a los PC si el servidor usa una CA interna (propiedad `CA_FILE`).
3. Compruebe el SHA-256 de `ClinicSignAgent-X.Y.Z.msi` con `SHA256SUMS.txt` del artefacto de la compilación. Si el hospital
   usa AppLocker/WDAC y exige ejecutables firmados, hace falta el certificado de firma de código (H-07); sin él el MSI sale
   sin firmar.

## Instalación silenciosa

Propiedades del MSI:

| Propiedad | Obligatoria | Descripción |
| --- | --- | --- |
| `SERVER_URL` | Sí | `https://servidor` (solo HTTPS) |
| `TENANT_ID` | Sí (al instalar) | ID del departamento (panel de IT → Integraciones → Clave del agente de impresión) |
| `AGENT_KEY` | Sí (al instalar) | Clave del agente del departamento. Oculta en el registro de `msiexec`. En una actualización se puede omitir junto con `TENANT_ID`: se conservan las del `.env` |
| `CA_FILE` | No | Ruta en el PC a la CA del hospital (PEM) |
| `SPOOL_DIR` | No | Carpeta de impresión (por defecto `C:\ProgramData\ClinicalPrintSign\spool`; sin barra final) |
| `DEPARTMENT` | No | Nombre del departamento (letras, números, espacios, `.`, `-` y `_`; máx. 60). Con bioPDF ya instalado, crea la impresora «Firma en tablet - {DEPARTMENT}». Sin él, no se toca ninguna impresora |

Comando (como administrador o SYSTEM):

```powershell
msiexec /i ClinicSignAgent-1.0.0.msi /qn /l*v C:\Windows\Temp\clinicsign-agent.log SERVER_URL=https://clinicsign.hospital.local TENANT_ID=<id del departamento> AGENT_KEY=<clave del agente> CA_FILE=C:\ClinicSign\ca.pem DEPARTMENT=Urgencias
```

`AGENT_KEY` está marcada como oculta: no aparece en el registro de `msiexec`. Aun así es un secreto: no la deje en scripts
versionados ni en recursos compartidos que pueda leer cualquiera. Si se filtra, genere otra en el panel y vuelva a
desplegar el MSI con la nueva en los PC del departamento.

### GPO

Un MSI de GPO (Configuración del equipo → Directivas → Configuración de software) no admite propiedades por línea de
comandos; use una **transformación** (`.mst`) con `SERVER_URL`, `TENANT_ID`, `AGENT_KEY`, `CA_FILE` y `DEPARTMENT`
(una por departamento), o un script de inicio del equipo con el comando anterior. Guarde la transformación donde solo
puedan leerla las cuentas de equipo del departamento: contiene la clave del agente.

### Intune

Aplicación de línea de negocio (`.msi`) con la línea de comandos de instalación:

```text
msiexec /i "ClinicSignAgent-1.0.0.msi" /qn SERVER_URL=https://clinicsign.hospital.local TENANT_ID=<id> AGENT_KEY=<clave> CA_FILE=C:\ClinicSign\ca.pem
```

Regla de detección: «MSI» con el código de producto, o archivo `C:\Program Files\ClinicSign Agent\windows-agent.exe`.
Asigne la aplicación al grupo de equipos de cada departamento (una por departamento, cada una con su clave).

## Comprobar la instalación

```powershell
Get-Service ClinicSignAgent
```

Debe estar `Running`. Imprima un documento de prueba: debe aparecer en la bandeja de las tablets del departamento, y en la
auditoría como `DOCUMENT_RECEIVED` con el nombre del PC. En el PC: logs en `C:\Program Files\ClinicSign Agent\` (`agent-AAAA-MM-DD.log` y los de WinSW).

## Actualizar

No hay actualización automática (ADR-0018). Despliegue la versión nueva del MSI por GPO o Intune, o instálela encima a mano
(`SERVER_URL` basta: si omite `TENANT_ID` y `AGENT_KEY` se conservan los del `.env`). Conserva el servicio y la
configuración.

## Desinstalar

```powershell
msiexec /x ClinicSignAgent-1.0.0.msi /qn
```

Detiene y elimina el servicio. **No borra** `C:\ProgramData\ClinicalPrintSign\` (PDF pendientes): bórrela si retira el
equipo. Un PC concreto no se puede revocar por separado: si un equipo retirado o robado conservaba la clave, genere otra
en el panel y redepliegue el MSI en el resto de PC del departamento.

## Problemas frecuentes

- **No aparece la impresora «Firma en tablet - …»:** bioPDF no estaba instalado al instalar el MSI (código 3 en el registro) o
  no se pasó `DEPARTMENT`; instale bioPDF y ejecute `windows-agent.exe --configure-printer --department "<nombre>"`.
- **El servicio no arranca:** revise `SERVER_URL` y `CA_FILE` en `C:\Program Files\ClinicSign Agent\.env` y el log.
- **El servidor deniega al agente (401/403 en los logs):** la clave del agente no es la vigente (se generó otra en el
  panel) o el `TENANT_ID` no es el del departamento. Reinstale el MSI con los valores actuales.
- **El MSI falla con «Faltan las propiedades TENANT_ID y AGENT_KEY»:** es una instalación nueva; páselas en la línea de
  comandos o en la transformación.
