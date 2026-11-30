<#
  Escribe la configuración del agente y prepara las carpetas (PD-05, T-05.4b). Lo ejecuta el MSI como acción personalizada.
  Valida cada parámetro con una lista blanca: los valores vienen de propiedades del MSI (línea de comandos de GPO/Intune).
  SIN VERIFICAR en un MSI real (ver docs/GUIA_DESPLIEGUE_AGENTE.md).
#>
param(
  [Parameter(Mandatory)][ValidatePattern('^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$')][string]$ServerUrl,
  [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$InstallDir,
  [ValidatePattern('^([A-Za-z]:\\[^"<>|*?]*)?$')][string]$CaFile = '',
  [ValidatePattern('^[A-Za-z]:\\[^"<>|*?]+$')][string]$SpoolDir = 'C:\ProgramData\ClinicalPrintSign\spool',
  [ValidatePattern('^([0-2][0-9]:[0-5][0-9]-[0-2][0-9]:[0-5][0-9])?$')][string]$UpdateBlockedHours = '07:00-20:00'
)
$ErrorActionPreference = 'Stop'

New-Item -ItemType Directory -Force -Path $SpoolDir, (Join-Path $env:ProgramData 'ClinicalPrintSign') | Out-Null

$lines = @(
  "API_BASE_URL=$ServerUrl",
  "SPOOL_DIR=$SpoolDir",
  "UPDATE_BLOCKED_HOURS=$UpdateBlockedHours"
)
if ($CaFile) { $lines += "AGENT_CA_FILE=$CaFile" }
# El agente se identifica con su certificado (windows-agent.exe --enroll): no hay clave ni departamento en el .env
[IO.File]::WriteAllText((Join-Path $InstallDir '.env'), ($lines -join "`r`n") + "`r`n", (New-Object Text.UTF8Encoding $false))

# La carpeta de impresión la escribe el servicio de cola de impresión (SYSTEM) y la lee el agente: nadie más
icacls.exe $SpoolDir /grant:r 'NT AUTHORITY\SYSTEM:(OI)(CI)F' 'NT SERVICE\ClinicSignAgent:(OI)(CI)M' 'BUILTIN\Administrators:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw "icacls falló sobre $SpoolDir ($LASTEXITCODE)" }
icacls.exe $SpoolDir /inheritance:r | Out-Null