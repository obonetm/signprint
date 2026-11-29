# Guía de despliegue silencioso del agente Windows (GPO e Intune)

> **Estado: sin verificar en un PC real.** El MSI, WinSW y las acciones personalizadas se escribieron sin acceso a Windows
> con WiX ni a un servicio de WinSW: pruebe todo en un PC piloto antes de desplegar. Lo que sí se probó en Windows de
> desarrollo: el cifrado DPAPI de la clave, las ACL con `icacls`, la validación de parámetros de `configure.ps1` y los
> tests del agente. La impresora virtual está **pendiente de decisión** (ADR-0015).

## Qué instala el MSI

- `C:\Program Files\ClinicSign Agent\`: `windows-agent.exe`, el servicio de Windows **ClinicSignAgent** (WinSW), la clave
  pública de las actualizaciones y los scripts de configuración.
- `C:\ProgramData\ClinicalPrintSign\`: identidad del agente (clave privada cifrada con DPAPI de máquina, certificado y
  metadatos), accesible solo para SYSTEM y la cuenta del servicio. La carpeta de impresión
  (`C:\ProgramData\ClinicalPrintSign\spool` por defecto) la escribe la cola de impresión y la lee el agente.
- El agente **genera su clave en el propio PC** y la clave nunca sale de él (ADR-0014).

## Antes de desplegar

1. IT genera un **código de registro** en el panel (Configuración → Integraciones → Agentes de impresión → «Generar código
   de registro»). Sirve para **un solo PC**, dura **15 minutos** y se muestra una vez. Para varios equipos hay que generar un
   código por equipo (o desplegar el MSI sin código y registrar cada PC después).
2. Copie la CA del hospital a los PC si el servidor usa una CA interna (propiedad `CA_FILE`).
3. Compruebe el SHA-256 de `ClinicSignAgent-X.Y.Z.msi` con `SHA256SUMS.txt` del artefacto de la compilación. Si el MSI no
   está firmado (falta el certificado de código, H-07), AppLocker/WDAC pueden bloquearlo.

## Instalación silenciosa

Propiedades del MSI:

| Propiedad | Obligatoria | Descripción |
| --- | --- | --- |
| `SERVER_URL` | Sí | `https://servidor` (solo HTTPS) |
| `ENROLLMENT_CODE` | No | Código de un solo uso. Sin él se instala el servicio **sin registrar** el agente (no enviará nada hasta registrarlo) |
| `CA_FILE` | No | Ruta en el PC a la CA del hospital (PEM) |
| `SPOOL_DIR` | No | Carpeta de impresión (por defecto `C:\ProgramData\ClinicalPrintSign\spool`) |

Comando (como administrador o SYSTEM):

```powershell
msiexec /i ClinicSignAgent-1.0.0.msi /qn /l*v C:\Windows\Temp\clinicsign-agent.log SERVER_URL=https://clinicsign.hospital.local ENROLLMENT_CODE=XXXX-XXXX-XXXX-XXXX CA_FILE=C:\ClinicSign\ca.pem
```

`ENROLLMENT_CODE` está marcada como oculta: no aparece en el registro de `msiexec`. Aun así, trátelo como un secreto de 15
minutos y no lo deje en scripts versionados.

### GPO

Un MSI de GPO (Configuración del equipo → Directivas → Configuración de software) no admite propiedades por línea de
comandos; use una **transformación** (`.mst`) con `SERVER_URL`, `CA_FILE` y, si procede, el código, o un script de
inicio del equipo con el comando anterior. El código caduca a los 15 minutos: para flotas grandes, despliegue **sin
código** y registre cada PC con `windows-agent.exe --enroll <código> --server https://servidor` desde una tarea que IT
lance con un código recién generado.

### Intune

Aplicación de línea de negocio (`.msi`) con la línea de comandos de instalación:

```text
msiexec /i "ClinicSignAgent-1.0.0.msi" /qn SERVER_URL=https://clinicsign.hospital.local CA_FILE=C:\ClinicSign\ca.pem
```

Regla de detección: «MSI» con el código de producto, o archivo `C:\Program Files\ClinicSign Agent\windows-agent.exe`.
Para registrar: script de PowerShell de plataforma que ejecute `windows-agent.exe --enroll <código>`.

## Comprobar la instalación

```powershell
Get-Service ClinicSignAgent
```

Debe estar `Running`. En el panel de IT, el equipo aparece en «Agentes de impresión» con su última conexión y versión. En el
PC: logs en `C:\Program Files\ClinicSign Agent\` (`agent-AAAA-MM-DD.log` y los de WinSW).

## Actualizar

- **Automática:** el agente consulta cada 6 h el manifiesto firmado, verifica la firma con la clave pública incrustada,
  descarga, comprueba tamaño y SHA-256 y reinicia el servicio. Las actualizaciones normales **no se aplican entre las
  07:00 y las 20:00** (`UPDATE_BLOCKED_HOURS` en el `.env` del agente); las marcadas como críticas se aplican de inmediato.
  Se desactiva con `AGENT_AUTO_UPDATE=false`. La publicación firma el manifiesto con
  `node tools/sign-manifest.js` (la clave privada no va al servidor ni al repositorio).
- **Manual:** instale el MSI nuevo encima (mismo comando, sin código): conserva el servicio, la identidad y la configuración.

## Desinstalar

```powershell
msiexec /x ClinicSignAgent-1.0.0.msi /qn
```

Detiene y elimina el servicio. **No borra** `C:\ProgramData\ClinicalPrintSign\` (identidad y PDF pendientes). Para retirar
el equipo del todo: revóquelo en el panel de IT (Agentes de impresión → Revocar) y borre esa carpeta.

## Problemas frecuentes

- **El servicio no arranca:** revise `SERVER_URL` y `CA_FILE` en `C:\Program Files\ClinicSign Agent\.env` y el log.
- **Certificado revocado o caducado (401/403 en los logs):** genere un código nuevo y ejecute
  `windows-agent.exe --enroll <código>` en ese PC (el certificado dura 1 año; el agente avisa 30 días antes).
- **El código no funciona:** ya se usó o pasaron 15 minutos; genere otro.
- **`AGENT_KEY` anterior:** mientras `AGENT_KEY_LEGACY_UNTIL` no haya vencido, los PC sin registrar siguen enviando con la
  clave por departamento. Cuando todos estén registrados, fije esa fecha en el `.env` del servidor.
