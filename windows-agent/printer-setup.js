// Cola de impresión «Firma en tablet - <departamento>» sobre bioPDF (PD-05, T-05.4b, ADR-0015).
//
// ClinicSign NO instala ni redistribuye bioPDF ni Ghostscript: la licencia es del hospital y la instala su IT. Esto solo
// comprueba si bioPDF está, crea la cola con el mismo controlador y puerto y escribe su global.ini para guardar sin
// diálogos en la carpeta del agente con nombre de archivo único.
//
// Formato de la configuración: documentación oficial de bioPDF (https://www.biopdf.com/guide/settings.php y
// configuration_files.php): sección [PDF Printer]; claves Output, ShowSettings, ShowSaveAs, ShowProgress, ShowPDF,
// ConfirmOverwrite, ConfirmNewFolder y DisableOptionDialog; macros <basedocname> y <guid>; global.ini en
// {CSIDL_COMMON_APPDATA}\PDF Writer\<nombre de la impresora>\ (sobrescribe el settings.ini de cada usuario).
//
// NO VERIFICADO con bioPDF instalado: que una cola nueva creada con el controlador y el puerto de la impresora base de
// bioPDF lea el global.ini de SU propio nombre. Comprobar en el PC piloto con
//   "C:\Program Files\bioPDF\PDF Writer\gui.exe" printer="Firma en tablet - <departamento>" info
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

/** Impresora que crea el instalador de bioPDF según su documentación («PDF Writer - bioPDF»). */
const DEFAULT_BASE_PRINTER = 'PDF Writer - bioPDF';
/** Código de salida cuando bioPDF no está instalado: el MSI lo ignora, pero queda en el registro (`/l*v`). */
const EXIT_BIOPDF_MISSING = 3;

const DEPARTMENT_RE = /^[\p{L}0-9 _.-]{1,60}$/u;
const SPOOL_DIR_RE = /^[A-Za-z]:\\[^<>"|*?\r\n%]+$/;

/** Nombre de la cola. El departamento se valida con lista blanca (acaba en un nombre de carpeta y de impresora). */
function printerNameFor(department) {
  if (!DEPARTMENT_RE.test(String(department ?? '')) || /^\.+$/.test(department)) throw new Error('departamento no válido (letras, números, espacios, punto, guion y guion bajo; máx. 60)');
  return `Firma en tablet - ${department}`;
}

function validateSpoolDir(spoolDir) {
  if (!SPOOL_DIR_RE.test(String(spoolDir ?? '')) || spoolDir.split('\\').includes('..')) throw new Error('SPOOL_DIR no válida (ruta absoluta de unidad local, sin .., <, >, comillas ni %)');
  return spoolDir.replace(/\\+$/, '');
}

/**
 * Contenido del global.ini: guardado automático, sin diálogos y con nombre único (`<basedocname>_<guid>.pdf`: conserva el
 * nombre del documento para las reglas de plantilla por palabra clave y el GUID evita que dos impresiones se pisen).
 */
function buildGlobalIni(spoolDir) {
  return [
    '[PDF Printer]',
    `Output=${validateSpoolDir(spoolDir)}\\<basedocname>_<guid>.pdf`,
    'ShowSettings=never',
    'ShowSaveAs=never',
    'ShowProgress=no',
    'ShowPDF=no',
    'ConfirmOverwrite=no',
    'ConfirmNewFolder=no',
    'DisableOptionDialog=yes',
    '',
  ].join('\r\n');
}

/** Ruta del global.ini de una impresora: {CSIDL_COMMON_APPDATA}\PDF Writer\<impresora>\global.ini. */
function globalIniPath(printerName, env = process.env) {
  return path.win32.join(env.ProgramData || 'C:\\ProgramData', 'PDF Writer', printerName, 'global.ini');
}

// Los valores van por variables de entorno, nunca interpolados en el texto del comando (sin inyección).
const PS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'];
const FIND_SCRIPT = "$p = Get-Printer -Name $env:CS_BASE -ErrorAction SilentlyContinue; if ($p) { @{ name = $p.Name; driver = $p.DriverName; port = $p.PortName } | ConvertTo-Json -Compress }; exit 0";
// $ErrorActionPreference='Stop' hace que un fallo de Add-Printer termine con código 1; exit 0 evita que el $? del Get-Printer sin resultado lo convierta en error
const CREATE_SCRIPT = "$ErrorActionPreference = 'Stop'; if (-not (Get-Printer -Name $env:CS_NAME -ErrorAction SilentlyContinue)) { Add-Printer -Name $env:CS_NAME -DriverName $env:CS_DRIVER -PortName $env:CS_PORT }; exit 0";

/**
 * Configura la cola. Devuelve { status: 'ok', printer, iniFile } o { status: 'biopdf-missing' }; lanza ante otros errores.
 * `run(cmd, args, { env })` y `fsImpl` son inyectables para las pruebas.
 */
function configurePrinter({ department, spoolDir, basePrinter = DEFAULT_BASE_PRINTER, env = process.env, run = execFileSync, fsImpl = fs }) {
  const printer = printerNameFor(department);
  const dir = validateSpoolDir(spoolDir);
  const base = String(basePrinter);
  if (!DEPARTMENT_RE.test(base)) throw new Error('nombre de la impresora base no válido');

  const out = String(run('powershell.exe', [...PS, FIND_SCRIPT], { env: { ...env, CS_BASE: base }, encoding: 'utf8', windowsHide: true })).trim();
  if (!out) return { status: 'biopdf-missing' };
  const found = JSON.parse(out);
  if (!found.driver || !found.port) throw new Error(`la impresora '${base}' no informa de su controlador o puerto`);

  run('powershell.exe', [...PS, CREATE_SCRIPT], { env: { ...env, CS_NAME: printer, CS_DRIVER: found.driver, CS_PORT: found.port }, encoding: 'utf8', windowsHide: true });

  fsImpl.mkdirSync(dir, { recursive: true });
  const iniFile = globalIniPath(printer, env);
  fsImpl.mkdirSync(path.win32.dirname(iniFile), { recursive: true });
  // UTF-8 con BOM (EF BB BF): bioPDF admite ANSI, UTF-8 con BOM y Unicode; así el nombre del departamento con tildes se lee bien
  fsImpl.writeFileSync(iniFile, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(buildGlobalIni(dir), 'utf8')]));
  return { status: 'ok', printer, iniFile };
}

function argValue(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** `windows-agent.exe --configure-printer --department <nombre> --spool-dir <ruta> [--base-printer <nombre>]` (lo ejecuta el MSI). */
async function main(argv = process.argv, env = process.env) {
  const result = configurePrinter({
    department: argValue(argv, '--department'),
    spoolDir: argValue(argv, '--spool-dir') || env.SPOOL_DIR || path.join(env.ProgramData || os.tmpdir(), 'ClinicalPrintSign', 'spool'),
    basePrinter: argValue(argv, '--base-printer') || DEFAULT_BASE_PRINTER,
    env,
  });
  if (result.status === 'biopdf-missing') {
    console.warn('AVISO: bioPDF no está instalado en este PC; no se ha creado la impresora de firma. Lo instala el IT del hospital (ver docs/GUIA_DESPLIEGUE_AGENTE.md) y después se repite: windows-agent.exe --configure-printer --department "<nombre>"');
    return EXIT_BIOPDF_MISSING;
  }
  console.log(`Impresora '${result.printer}' configurada (${result.iniFile}).`);
  return 0;
}

module.exports = { configurePrinter, buildGlobalIni, globalIniPath, printerNameFor, validateSpoolDir, main, DEFAULT_BASE_PRINTER, EXIT_BIOPDF_MISSING };
