import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { machineId as getMachineId } from 'node-machine-id';
import { logger } from '../lib/logger';

/**
 * Licencia del software. Es un control contractual, no una frontera de seguridad (auditoría B2): quien
 * controla el servidor puede saltársela. Se comprueba al arrancar (sin licencia válida no arranca) y
 * después periódicamente: si deja de ser válida (caducada, sustituida o borrada) el servidor NO se
 * detiene, sino que pasa a solo lectura (ver `licenseReadOnlyGuard` en app.ts) y lo avisa.
 */

export interface LicenseCheckResult {
  valid: boolean;
  /** Motivo legible cuando no es válida (va al log y al detalle del health para IT). */
  reason?: string;
  expirationDate?: string;
}

export interface LicenseStatus extends LicenseCheckResult {
  checkedAt: string;
}

export interface LicensePaths {
  licensePath?: string;
  publicKeyPath?: string;
}

/** Aviso en el log cuando faltan menos días que estos para la caducidad. */
export const LICENSE_EXPIRY_WARNING_DAYS = 30;
const DEFAULT_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const exists = (p: string) => fs.promises.access(p).then(() => true).catch(() => false);

async function defaultLicensePath(): Promise<string> {
  const local = path.join(process.cwd(), 'license.key');
  return (await exists(local)) ? local : path.join(process.cwd(), '../license.key');
}

/**
 * Clave pública alternativa (LICENSE_PUBLIC_KEY_PATH) SOLO fuera de producción: la usa el job E2E del CI con
 * una licencia efímera que firma él mismo (AUDITORIA CI-1). Con NODE_ENV=production (la imagen Docker) se ignora.
 */
function nonProductionPublicKey(): string | undefined {
  if (process.env.NODE_ENV === 'production') return undefined;
  return process.env.LICENSE_PUBLIC_KEY_PATH || undefined;
}

/** Comprueba firma, hardware (fuera de Docker) y caducidad. Nunca termina el proceso. */
export async function evaluateLicense(paths: LicensePaths = {}, now: Date = new Date()): Promise<LicenseCheckResult> {
  const licensePath = paths.licensePath ?? await defaultLicensePath();
  const publicKeyPath = paths.publicKeyPath ?? nonProductionPublicKey() ?? path.join(__dirname, '../../keys/public_key.pem');

  if (!(await exists(publicKeyPath))) {
    return { valid: false, reason: 'El sistema ha sido manipulado (falta la llave pública).' };
  }
  if (!(await exists(licensePath))) {
    return { valid: false, reason: 'No se ha encontrado el archivo license.key.' };
  }

  let licenseData: { machineId?: unknown; expirationDate?: unknown; signature?: unknown } | null;
  try {
    licenseData = JSON.parse(await fs.promises.readFile(licensePath, 'utf8'));
  } catch {
    return { valid: false, reason: 'El archivo de licencia está corrupto o es inválido.' };
  }

  const { machineId, expirationDate, signature } = licenseData ?? {};
  if (typeof machineId !== 'string' || typeof expirationDate !== 'string' || typeof signature !== 'string' || !machineId || !expirationDate || !signature) {
    return { valid: false, reason: 'El archivo de licencia está incompleto.' };
  }

  // 1. Firma criptográfica
  const verify = crypto.createVerify('SHA256');
  verify.update(JSON.stringify({ machineId, expirationDate }));
  verify.end();
  let isValidSignature = false;
  try {
    isValidSignature = verify.verify(await fs.promises.readFile(publicKeyPath, 'utf8'), signature, 'base64');
  } catch {
    isValidSignature = false;
  }
  if (!isValidSignature) {
    return { valid: false, reason: 'La firma digital de la licencia ha sido manipulada o falsificada.', expirationDate };
  }

  // 2. Hardware binding (en Docker el id de máquina no es estable)
  if (process.env.IS_DOCKER !== 'true') {
    const actualMachineId = await getMachineId();
    if (machineId !== actualMachineId) {
      return { valid: false, reason: `Esta licencia no pertenece a este ordenador (autorizado: ${machineId}; actual: ${actualMachineId}).`, expirationDate };
    }
  }

  // 3. Caducidad
  const expiration = new Date(expirationDate);
  if (Number.isNaN(expiration.getTime()) || now > expiration) {
    return { valid: false, reason: `La licencia del software ha expirado (${expirationDate}).`, expirationDate };
  }

  return { valid: true, expirationDate };
}

/** Comprobación de arranque: sin licencia válida el servidor no arranca. */
export async function verifyLicense(paths: LicensePaths = {}): Promise<void> {
  logger.info('[Licencia] Comprobando integridad del software...');
  const result = await evaluateLicense(paths);
  if (!result.valid) {
    logger.fatal(`❌ ERROR FATAL: ${result.reason}`);
    logger.fatal('Contacte con el proveedor para adquirir o renovar la licencia.');
    process.exit(1);
  }
  if (process.env.IS_DOCKER === 'true') {
    logger.info('ℹ️  Modo Docker: Omitiendo verificación de Hardware Binding.');
  }
  setStatus(result);
  logger.info('✅ Licencia válida y verificada. Acceso concedido.');
}

// ── Estado en memoria y comprobación periódica ─────────────────────────────────

let status: LicenseStatus = { valid: true, checkedAt: new Date().toISOString() };

function setStatus(result: LicenseCheckResult): void {
  status = { ...result, checkedAt: new Date().toISOString() };
}

export function getLicenseStatus(): LicenseStatus {
  return status;
}

/** true si la última comprobación periódica encontró la licencia no válida: solo lectura. */
export function isLicenseReadOnly(): boolean {
  return !status.valid;
}

/** Solo para tests. */
export function setLicenseStatusForTests(result: LicenseCheckResult): void {
  setStatus(result);
}

/** Ejecuta una comprobación, actualiza el estado y avisa en el log de los cambios. */
export async function checkLicenseNow(check: () => Promise<LicenseCheckResult> = () => evaluateLicense()): Promise<LicenseStatus> {
  const wasValid = status.valid;
  let result: LicenseCheckResult;
  try {
    result = await check();
  } catch (error) {
    result = { valid: false, reason: `No se pudo comprobar la licencia: ${(error as Error)?.message ?? 'error desconocido'}` };
  }
  setStatus(result);

  if (!result.valid) {
    if (wasValid) {
      logger.error(`❌ [Licencia] La licencia ha dejado de ser válida: ${result.reason} El servidor pasa a MODO SOLO LECTURA (no se aceptan subidas, firmas ni cambios). Contacte con el proveedor.`);
    }
  } else {
    if (!wasValid) logger.info('✅ [Licencia] Licencia válida de nuevo: se reanuda el funcionamiento normal.');
    const days = result.expirationDate ? Math.floor((new Date(result.expirationDate).getTime() - Date.now()) / DAY_MS) : Infinity;
    if (days < LICENSE_EXPIRY_WARNING_DAYS) {
      logger.warn(`⚠️  [Licencia] La licencia caduca en ${days} día(s) (${result.expirationDate}). Renuévela para evitar el modo solo lectura.`);
    }
  }
  return status;
}

/**
 * Programa la comprobación periódica (LICENSE_CHECK_INTERVAL_MS, por defecto cada 6 h). El temporizador
 * no mantiene vivo el proceso. Devuelve el temporizador para poder pararlo.
 */
export function startLicenseMonitor(
  intervalMs: number = Number(process.env.LICENSE_CHECK_INTERVAL_MS) || DEFAULT_CHECK_INTERVAL_MS,
  check?: () => Promise<LicenseCheckResult>
): NodeJS.Timeout {
  const timer = setInterval(() => { void checkLicenseNow(check); }, intervalMs);
  timer.unref();
  return timer;
}
