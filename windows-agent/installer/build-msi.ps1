<#
  Compila el MSI del agente (PD-05, T-05.4b/c). Lo ejecuta el job «windows-agent-msi» en un runner Windows:
    1. ejecutable único con pkg (npm run build:exe);
    2. WinSW descargado con SHA-256 FIJADO (WINSW_SHA256: lo comprueba y fija una persona; sin él el script falla);
    3. WiX v4 (dotnet tool) -> ClinicSignAgent-<versión>.msi;
    4. firma con signtool SOLO si existen los secretos de firma de código (H-07); sin ellos deja el MSI sin firmar.
  Ningún secreto va en el repositorio: el certificado llega por variables de entorno del job.
  SIN VERIFICAR (no hay Windows con WiX en el entorno de desarrollo).
#>
param(
  [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
  [string]$WinSwVersion = 'v2.12.0',
  [string]$WinSwSha256 = $env:WINSW_SHA256,
  [string]$UpdatePublicKey = $env:UPDATE_PUBLIC_KEY_PEM,
  [string]$OutDir = 'dist',
  # Solo para la prueba de humo de la CI (MSI que nunca se publica): sin WINSW_SHA256 usa la huella de lo descargado
  [switch]$AllowUnpinnedWinSw
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$stage = Join-Path $root 'installer-staging'
if (Test-Path $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stage, (Join-Path $root $OutDir) | Out-Null

if (-not $WinSwSha256 -and -not $AllowUnpinnedWinSw) { throw 'Falta WINSW_SHA256: fije el SHA-256 de WinSW-x64.exe tras comprobarlo en la release oficial.' }
if (-not $UpdatePublicKey) { throw 'Falta UPDATE_PUBLIC_KEY_PEM: clave pública Ed25519 con la que el agente verifica las actualizaciones.' }

# 1. Ejecutable
Push-Location $root
npm ci
npm version $Version --no-git-tag-version --allow-same-version | Out-Null
Set-Content -Path (Join-Path $root 'update-key.pem') -Value $UpdatePublicKey -Encoding ascii
npm run build:exe
Pop-Location
Copy-Item (Join-Path $root 'bin\windows-agent.exe') $stage
Copy-Item (Join-Path $root 'update-key.pem') $stage

# 2. WinSW con hash fijado
$winsw = Join-Path $stage 'WinSW-x64.exe'
Invoke-WebRequest -Uri "https://github.com/winsw/winsw/releases/download/$WinSwVersion/WinSW-x64.exe" -OutFile $winsw
$actual = (Get-FileHash $winsw -Algorithm SHA256).Hash.ToLower()
if ($WinSwSha256) {
  if ($actual -ne $WinSwSha256.ToLower()) { throw "SHA-256 de WinSW inesperado ($actual)." }
} else {
  Write-Warning "WinSW sin huella fijada (solo prueba de humo, no publicar este MSI): $actual"
}

foreach ($f in 'ClinicSignAgent.xml', 'configure.ps1', 'install-service.ps1') { Copy-Item (Join-Path $PSScriptRoot $f) $stage }

# 3. MSI
dotnet tool install --global wix --version 4.0.5 | Out-Null
$msi = Join-Path $root "$OutDir\ClinicSignAgent-$Version.msi"
wix build (Join-Path $PSScriptRoot 'Product.wxs') -d AgentVersion=$Version -d StagingDir=$stage -arch x64 -o $msi
if ($LASTEXITCODE -ne 0) { throw 'wix build falló.' }

# 4. Firma de código (H-07): solo si hay certificado en el entorno del job
if ($env:CODE_SIGN_PFX_BASE64 -and $env:CODE_SIGN_PFX_PASSWORD) {
  $pfx = Join-Path $stage 'sign.pfx'
  [IO.File]::WriteAllBytes($pfx, [Convert]::FromBase64String($env:CODE_SIGN_PFX_BASE64))
  try {
    signtool sign /f $pfx /p $env:CODE_SIGN_PFX_PASSWORD /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 $msi
    if ($LASTEXITCODE -ne 0) { throw 'signtool falló.' }
  } finally { if (Test-Path $pfx) { Remove-Item -LiteralPath $pfx -Force } }
  Write-Output "MSI firmado: $msi"
} else {
  Write-Warning 'Sin certificado de firma de código (H-07): el MSI queda SIN FIRMAR.'
}
Get-FileHash $msi -Algorithm SHA256 | ForEach-Object { "$($_.Hash.ToLower())  $(Split-Path $msi -Leaf)" } | Set-Content (Join-Path $root "$OutDir\SHA256SUMS.txt") -Encoding ascii
