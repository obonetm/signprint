<#
  Crea la impresora «Firma en tablet – <departamento>» con guardado automático en la carpeta del agente (PD-05, T-05.4b).
  PENDIENTE DE DECISIÓN (ADR-0015): qué controlador de impresora virtual se usa. «Microsoft Print To PDF» NO sirve (pide el
  nombre de archivo o sobrescribe siempre el mismo) y Ghostscript es AGPL. Este script solo crea la cola sobre un
  controlador y un puerto que el despliegue YA haya instalado y configurado; no instala ningún controlador.
  SIN VERIFICAR.
#>
param(
  [Parameter(Mandatory)][ValidatePattern('^[\p{L}0-9 _.\-]{1,60}$')][string]$Department,
  [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$DriverName,
  [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$PortName
)
$ErrorActionPreference = 'Stop'
$name = "Firma en tablet - $Department"
if (-not (Get-PrinterDriver -Name $DriverName -ErrorAction SilentlyContinue)) { throw "El controlador '$DriverName' no está instalado (ver ADR-0015)." }
if (-not (Get-PrinterPort -Name $PortName -ErrorAction SilentlyContinue)) { throw "El puerto '$PortName' no existe (ver ADR-0015)." }
if (Get-Printer -Name $name -ErrorAction SilentlyContinue) { Write-Output "La impresora '$name' ya existe."; return }
Add-Printer -Name $name -DriverName $DriverName -PortName $PortName
Write-Output "Impresora '$name' creada."