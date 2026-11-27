import fs from 'fs';
import path from 'path';
import prisma from '../lib/prisma';
import { getLicenseStatus } from './license.service';
import { logger } from '../lib/logger';
import { prop } from '../utils/unknown';
import { TEST_CERTIFICATE_SEAL_MARK } from './verification.service';
import { ENGINE_TIMEOUTS, engineFetch } from '../lib/engine-client';

/**
 * Estado del servicio (auditoría B1). El endpoint público solo devuelve `{ status }`; el detalle
 * (BD, motor, licencia, versiones) solo lo ve IT autenticado en `GET /api/health/details`.
 *
 * Códigos (los usa el healthcheck de docker-compose, que solo considera fallo un 5xx):
 *   200 ok · 207 degradado (motor caído o licencia no válida: el contenedor sigue sano) · 503 sin BD.
 */

export type PublicHealthStatus = 'ok' | 'degraded';

export interface HealthReport {
  httpStatus: 200 | 207 | 503;
  status: PublicHealthStatus;
  details: {
    timestamp: string;
    uptimeSeconds: number;
    services: {
      database: 'up' | 'down';
      pythonEngine: 'up' | 'down';
      license: 'valid' | 'invalid';
    };
    license: ReturnType<typeof getLicenseStatus> & { readOnly: boolean };
    versions: { backend: string; node: string; pythonEngine?: string };
    /**
     * SEC-9: el motor sella con su certificado autofirmado de pruebas (ENGINE_DEV_CERT) y cuántos documentos del
     * departamento se sellaron así (hay que volver a firmarlos, aunque el motor ya tenga un certificado real).
     */
    sealing: { testCertificate: boolean; testCertificateDocuments: number | null };
  };
}


let backendVersion: string | undefined;
function readBackendVersion(): string {
  if (backendVersion === undefined) {
    try {
      backendVersion = JSON.parse(fs.readFileSync(path.join(__dirname, '../../package.json'), 'utf8')).version ?? 'desconocida';
    } catch {
      backendVersion = 'desconocida';
    }
  }
  return backendVersion!;
}

async function checkEngine(): Promise<{ up: boolean; version?: string; devCert: boolean }> {
  try {
    // Misma URL y clave que el resto de llamadas al motor (antes la URL por defecto era distinta: INT-1)
    const res = await engineFetch('/health', { method: 'GET', timeoutMs: ENGINE_TIMEOUTS.health });
    if (!res.ok) return { up: false, devCert: false };
    const body: unknown = await res.json().catch(() => ({}));
    const version = prop(body, 'pymupdf_version');
    return { up: true, version: typeof version === 'string' ? `pymupdf ${version}` : undefined, devCert: prop(body, 'dev_cert') === true };
  } catch {
    return { up: false, devCert: false };
  }
}

/** Documentos del departamento sellados con el certificado de pruebas (null si no se pudo contar). */
async function countTestCertificateDocuments(tenantId: string): Promise<number | null> {
  try {
    return await prisma.document.count({ where: { tenantId, sealJson: { contains: TEST_CERTIFICATE_SEAL_MARK } } });
  } catch (error) {
    logger.error({ err: error }, '[Health] No se pudieron contar los documentos sellados con el certificado de pruebas');
    return null;
  }
}

/**
 * Estado del servicio. Con `tenantId` (detalle para IT) cuenta además los documentos de ese departamento
 * sellados con el certificado de pruebas; el endpoint público no lo necesita.
 */
export async function collectHealth(tenantId?: string): Promise<HealthReport> {
  let database: 'up' | 'down' = 'down';
  try {
    await prisma.$queryRaw`SELECT 1`;
    database = 'up';
  } catch (error) {
    // El detalle va al log del servidor; ni el público ni IT reciben el texto del error
    logger.error({ err: error }, '[Health] La base de datos no responde');
  }

  const engine = await checkEngine();
  const license = getLicenseStatus();
  const testCertificateDocuments = tenantId && database === 'up' ? await countTestCertificateDocuments(tenantId) : null;

  // SEC-9: sellar con el certificado de pruebas es un estado degradado (los PDF no tienen validez legal)
  const httpStatus = database === 'down' ? 503 : (!engine.up || !license.valid || engine.devCert ? 207 : 200);
  return {
    httpStatus,
    status: httpStatus === 200 ? 'ok' : 'degraded',
    details: {
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      services: {
        database,
        pythonEngine: engine.up ? 'up' : 'down',
        license: license.valid ? 'valid' : 'invalid',
      },
      license: { ...license, readOnly: !license.valid },
      versions: { backend: readBackendVersion(), node: process.version, pythonEngine: engine.version },
      sealing: { testCertificate: engine.devCert, testCertificateDocuments },
    },
  };
}
