import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Request } from 'express';
import { AppError } from '../errors';

/**
 * Generación del instalador del agente Windows (install.bat).
 *
 * Todo lo que se escribe en el .bat se valida con listas blancas: la URL base solo puede ser
 * http(s)://host[:puerto] con caracteres de nombre de host (nada de &, ", %, espacios...), y el hash es
 * hexadecimal. La URL sale de PUBLIC_BASE_URL; solo en desarrollo/standalone se deriva (validada) de la
 * petición. El .bat verifica el SHA-256 del ejecutable descargado antes de instalarlo.
 */

export const AGENT_EXE_NAME = 'windows-agent.exe';

export const agentDownloadsDir = (): string => process.env.AGENT_DOWNLOADS_DIR || path.join(process.cwd(), 'downloads');

const LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
const BASE_URL_RE = new RegExp(`^https?://${LABEL}(?:\\.${LABEL})*(?::\\d{1,5})?$`);
const SHA256_RE = /^[a-f0-9]{64}$/;

export class InstallerError extends AppError {
  constructor(message: string, statusCode: number) {
    super(message, statusCode);
    this.name = 'InstallerError';
  }
}

export const isSafeBaseUrl = (url: string): boolean => BASE_URL_RE.test(url);

/** En producción con proxy la URL pública debe estar configurada; no se confía en cabeceras del cliente. */
export function resolveBaseUrl(req: Pick<Request, 'headers' | 'protocol'>): string {
  const configured = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (configured) {
    if (!isSafeBaseUrl(configured)) {
      throw new InstallerError('PUBLIC_BASE_URL no es válida (se espera http(s)://host[:puerto]).', 500);
    }
    return configured;
  }

  const productionLike = process.env.NODE_ENV === 'production' && process.env.STANDALONE_MODE !== 'true';
  if (productionLike) {
    throw new InstallerError('PUBLIC_BASE_URL no está configurada: no se puede generar el instalador.', 503);
  }

  // Desarrollo / modo standalone en LAN: se deriva de la petición, pero solo si es una URL inocua.
  // El esquema sale de req.protocol (Express solo mira X-Forwarded-Proto si 'trust proxy' lo permite).
  const derived = `${req.protocol}://${req.headers.host ?? ''}`;
  if (!isSafeBaseUrl(derived)) {
    throw new InstallerError('Host de la petición no válido.', 400);
  }
  return derived;
}

let hashCache: { file: string; mtimeMs: number; size: number; sha256: string } | null = null;

/** SHA-256 del ejecutable que se sirve en /downloads (null si no existe). Se recalcula si el archivo cambia. */
export async function agentExeSha256(): Promise<string | null> {
  const file = path.join(agentDownloadsDir(), AGENT_EXE_NAME);
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(file);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;

  if (hashCache && hashCache.file === file && hashCache.mtimeMs === stat.mtimeMs && hashCache.size === stat.size) {
    return hashCache.sha256;
  }
  const sha256 = await new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', c => hash.update(c)).on('error', reject).on('end', () => resolve(hash.digest('hex')));
  });
  hashCache = { file, mtimeMs: stat.mtimeMs, size: stat.size, sha256 };
  return sha256;
}

export function buildInstallScript(params: { baseUrl: string; sha256: string }): string {
  const { baseUrl, sha256 } = params;
  if (!isSafeBaseUrl(baseUrl)) throw new Error('URL base no segura para el instalador.');
  if (!SHA256_RE.test(sha256)) throw new Error('Hash SHA-256 inválido para el instalador.');

  // Delayed expansion (!VAR!) en las comprobaciones: lo escrito por el usuario no se interpreta como comandos.
  return `@echo off
setlocal EnableExtensions EnableDelayedExpansion
set "INSTALL_DIR=C:\\ClinicalPrintSign"
set "EXE=!INSTALL_DIR!\\windows-agent.exe"
set "EXPECTED_SHA256=${sha256}"

echo ======================================================
echo Instalando Agente de Impresion Clinical-Print-Sign...
echo ======================================================

mkdir "!INSTALL_DIR!" 2>nul

echo Descargando ejecutable desde el servidor local...
curl -s -S -f -o "!EXE!.tmp" "${baseUrl}/downloads/${AGENT_EXE_NAME}"
if errorlevel 1 (
    echo ERROR: No se pudo descargar el agente. Verifica tu conexion.
    del "!EXE!.tmp" 2>nul
    pause
    exit /b 1
)

echo Verificando integridad del ejecutable (SHA-256)...
set "ACTUAL_SHA256="
for /f "skip=1 tokens=* delims=" %%H in ('certutil -hashfile "!EXE!.tmp" SHA256') do if not defined ACTUAL_SHA256 set "ACTUAL_SHA256=%%H"
set "ACTUAL_SHA256=!ACTUAL_SHA256: =!"
if /i not "!ACTUAL_SHA256!"=="!EXPECTED_SHA256!" (
    echo ERROR: El ejecutable descargado NO coincide con el hash esperado. Instalacion cancelada.
    del "!EXE!.tmp" 2>nul
    pause
    exit /b 1
)
move /y "!EXE!.tmp" "!EXE!" >nul

echo.
echo Datos del departamento (panel IT ^> Integraciones ^> Clave del agente de impresion):
set "TENANT_ID="
set /p "TENANT_ID=ID del departamento: "
if "!TENANT_ID!"=="" goto :invalid
echo !TENANT_ID!| findstr /r /x "[0-9a-fA-F-][0-9a-fA-F-]*" >nul || goto :invalid
set "AGENT_KEY="
set /p "AGENT_KEY=Clave del agente: "
if "!AGENT_KEY!"=="" goto :invalid
echo !AGENT_KEY!| findstr /r /x "[0-9a-fA-F][0-9a-fA-F]*" >nul || goto :invalid

echo Configurando conexion con el servidor hospitalario...
(
    echo API_BASE_URL=${baseUrl}
    echo API_UPLOAD_URL=${baseUrl}/api/documents/upload
    echo STANDALONE_MODE=false
    echo TENANT_ID=!TENANT_ID!
    echo AGENT_KEY=!AGENT_KEY!
) > "!INSTALL_DIR!\\.env"
rem La clave del agente solo debe poder leerla el usuario que instala
icacls "!INSTALL_DIR!\\.env" /inheritance:r /grant:r "%USERNAME%:F" >nul

echo Creando envoltorio silencioso (VBScript)...
(
    echo Set WshShell = CreateObject("WScript.Shell"^)
    echo WshShell.CurrentDirectory = "!INSTALL_DIR!"
    echo WshShell.Run chr(34^) ^& "!EXE!" ^& Chr(34^), 0, false
) > "!INSTALL_DIR!\\run.vbs"

echo Anadiendo al Inicio automatico de Windows...
copy /Y "!INSTALL_DIR!\\run.vbs" "%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\ClinicalPrintSign.vbs" >nul

echo Iniciando el agente en segundo plano...
wscript "!INSTALL_DIR!\\run.vbs"

echo ======================================================
echo INSTALACION COMPLETADA CON EXITO
echo El Agente de impresion ya se esta ejecutando.
echo ======================================================
pause
exit /b 0

:invalid
echo ERROR: Valor no valido (solo caracteres hexadecimales). Instalacion cancelada.
pause
exit /b 1
`;
}
