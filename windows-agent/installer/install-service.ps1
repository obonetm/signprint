<#
  Registra el servicio de Windows con WinSW si aún no existe (PD-05, T-05.4a). Es idempotente: en una actualización del MSI
  el servicio ya está registrado y no se vuelve a instalar. Debe ejecutarse ANTES de configurar permisos y registrar el
  agente, porque la cuenta virtual «NT SERVICE\ClinicSignAgent» solo existe cuando el servicio está registrado.
  SIN VERIFICAR con WinSW real.
#>
param(
  [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$InstallDir
)
$ErrorActionPreference = 'Stop'
$wrapper = Join-Path $InstallDir 'ClinicSignAgent.exe'
if (-not (Test-Path -LiteralPath $wrapper)) { throw "No existe $wrapper" }

if (Get-Service -Name 'ClinicSignAgent' -ErrorAction SilentlyContinue) {
  Write-Output 'El servicio ClinicSignAgent ya está registrado.'
  return
}
& $wrapper install
if ($LASTEXITCODE -ne 0) { throw "WinSW no pudo registrar el servicio ($LASTEXITCODE)." }
Write-Output 'Servicio ClinicSignAgent registrado.'
