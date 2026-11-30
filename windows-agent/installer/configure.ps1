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
  # ADR-0018: departamento y clave del agente (panel de IT > Integraciones). Vacíos en una actualización: se conservan
  [ValidatePattern('^([0-9a-fA-F-]{36})?$')][string]$TenantId = '',
  [ValidatePattern('^([0-9a-fA-F]{64})?$')][string]$AgentKey = ''
)
$ErrorActionPreference = 'Stop'

New-Item -ItemType Directory -Force -Path $SpoolDir, (Join-Path $env:ProgramData 'ClinicalPrintSign') | Out-Null

$envFile = Join-Path $InstallDir '.env'
if (-not $TenantId -or -not $AgentKey) {
  # Actualización sin propiedades: se reutilizan el departamento y la clave del .env que ya existe
  if (Test-Path -LiteralPath $envFile) {
    foreach ($line in Get-Content -LiteralPath $envFile) {
      if (-not $TenantId -and $line -match '^TENANT_ID=([0-9a-fA-F-]{36})$') { $TenantId = $Matches[1] }
      if (-not $AgentKey -and $line -match '^AGENT_KEY=([0-9a-fA-F]{64})$') { $AgentKey = $Matches[1] }
    }
  }
  if (-not $TenantId -or -not $AgentKey) { throw 'Faltan TENANT_ID y AGENT_KEY (panel de IT > Integraciones > Clave del agente de impresión).' }
}

$lines = @(
  "API_BASE_URL=$ServerUrl",
  "SPOOL_DIR=$SpoolDir",
  "TENANT_ID=$TenantId",
  "AGENT_KEY=$AgentKey"
)
if ($CaFile) { $lines += "AGENT_CA_FILE=$CaFile" }
[IO.File]::WriteAllText($envFile, ($lines -join "`r`n") + "`r`n", (New-Object Text.UTF8Encoding $false))
# La clave del agente solo la leen el servicio, SYSTEM y los administradores
icacls.exe $envFile /inheritance:r /grant:r 'NT AUTHORITY\SYSTEM:F' 'NT SERVICE\ClinicSignAgent:R' 'BUILTIN\Administrators:F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw "icacls falló sobre $envFile ($LASTEXITCODE)" }

# La carpeta de impresión la escribe el servicio de cola de impresión (SYSTEM) y la lee el agente: nadie más
icacls.exe $SpoolDir /grant:r 'NT AUTHORITY\SYSTEM:(OI)(CI)F' 'NT SERVICE\ClinicSignAgent:(OI)(CI)M' 'BUILTIN\Administrators:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw "icacls falló sobre $SpoolDir ($LASTEXITCODE)" }
icacls.exe $SpoolDir /inheritance:r | Out-Null