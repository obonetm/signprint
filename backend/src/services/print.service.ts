import { runAsTenant } from '../lib/tenant-context';
import { execFile } from 'child_process';
import util from 'util';
import prisma from '../lib/prisma';
import fs from 'fs';
import { AppError } from '../errors';
import { logger } from '../lib/logger';
import { errorCode } from '../utils/unknown';
import { config, configFrom } from '../config-schema';

const execFilePromise = util.promisify(execFile);

/**
 * Valida que un nombre de impresora no contenga caracteres peligrosos.
 * Solo permite alfanuméricos, guiones, guiones bajos, puntos y espacios.
 */
function sanitizePrinterName(name: string): string {
  if (!/^[a-zA-Z0-9_\-.\s]+$/.test(name)) {
    throw new AppError('El nombre de la impresora configurada no es válido (solo letras, números, espacios, guiones y puntos).', 422);
  }
  return name.trim();
}

/**
 * Destino de impresión (L8). `lp` habla con un servidor CUPS:
 *  - CUPS_SERVER=host[:puerto] (o ruta a un socket Unix): se usa ese servidor (`lp -h`). Obligatorio en Docker,
 *    donde el contenedor no tiene un CUPS propio ni ve las impresoras del host.
 *  - Sin CUPS_SERVER fuera de Docker (standalone en Linux/macOS): el CUPS local por defecto.
 *  - Windows standalone no tiene `lp`: la impresión la hace el agente de Windows; el servidor responde con un error claro.
 */
const CUPS_SERVER_PATTERN = /^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]{0,252})(?::\d{1,5})?|\[[0-9A-Fa-f:]+\](?::\d{1,5})?|\/[A-Za-z0-9._/-]{1,200})$/;

export interface PrintTarget {
  /** Argumentos previos a `-d` (p. ej. ['-h', 'cups:631']), o [] para el CUPS local. */
  serverArgs: string[];
}

export function resolvePrintTarget(env?: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): PrintTarget {
  const cfg = env ? configFrom(env) : config;
  const server = cfg.cupsServer;
  if (server) {
    if (!CUPS_SERVER_PATTERN.test(server)) {
      throw new AppError('CUPS_SERVER no es válido: use host, host:puerto o la ruta de un socket (p. ej. cups.hospital.local:631).', 503, 'PRINT_NOT_CONFIGURED');
    }
    return { serverArgs: ['-h', server] };
  }
  if (cfg.isDocker) {
    throw new AppError('La impresión no está configurada: defina CUPS_SERVER (servidor CUPS del hospital, p. ej. cups.hospital.local:631) en el despliegue Docker. Consulte la guía de despliegue de IT.', 503, 'PRINT_NOT_CONFIGURED');
  }
  if (platform === 'win32') {
    throw new AppError('En Windows la impresión desde el servidor no está disponible: configure CUPS_SERVER o imprima desde el agente de Windows.', 503, 'PRINT_NOT_CONFIGURED');
  }
  return { serverArgs: [] };
}

export class PrintService {
  /** Con el contexto del departamento que recibe (RLS, ADR-0011), se llame desde donde se llame. */
  static printDocument(...args: Parameters<typeof PrintService.printDocumentUnscoped>): ReturnType<typeof PrintService.printDocumentUnscoped> {
    return runAsTenant(args[0], () => PrintService.printDocumentUnscoped(...args));
  }

  private static async printDocumentUnscoped(tenantId: string, documentPath: string, originPc?: string): Promise<void> {
    let printerName: string | undefined;

    // 1. Si tenemos originPc, intentamos buscar la impresora específica de ese mapeo
    if (originPc) {
      const mapping = await prisma.deviceMapping.findUnique({
        where: { tenantId_originPc: { tenantId, originPc } }
      });
      if (mapping?.printerName) {
        printerName = mapping.printerName;
      }
    }

    // 2. Si no hay impresora específica o no se pasó originPc, hacemos fallback a la global
    if (!printerName) {
      const settings = await prisma.setting.findMany({
        where: { tenantId }
      });
      const globalPrinter = settings.find(s => s.key === 'printer_name')?.value;
      if (globalPrinter) {
        printerName = globalPrinter;
      }
    }

    if (!printerName) {
      throw new AppError('No hay ninguna impresora configurada para este centro (ni específica ni global).', 422);
    }

    // Sanitizar el nombre de la impresora antes de usarlo en el comando
    const safePrinterName = sanitizePrinterName(printerName);
    const { serverArgs } = resolvePrintTarget();

    const exists = await fs.promises.access(documentPath).then(() => true).catch(() => false);
    if (!exists) {
      throw new AppError('No se encuentra el documento físico para imprimir.', 404);
    }

    try {
      // Uso de execFile (sin shell) para prevenir inyección de comandos.
      // Los argumentos se pasan como array, nunca se interpolan en un string.
      await execFilePromise('lp', [...serverArgs, '-d', safePrinterName, documentPath]);
    } catch (error: unknown) {
      logger.error({ err: error }, 'Error al ejecutar comando de impresión');
      if (errorCode(error) === 'ENOENT') {
        throw new AppError('El servidor no tiene el cliente de impresión (lp/cups-client) instalado. Contacte con IT.', 503, 'PRINT_NOT_CONFIGURED');
      }
      // stderr de `lp` puede contener rutas y nombres internos: va al log, no al cliente
      throw new AppError('No se pudo enviar el documento a la impresora. Revise la configuración de impresión o contacte con IT.', 502);
    }
  }
}
