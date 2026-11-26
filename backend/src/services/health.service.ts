import fs from 'fs';
import path from 'path';
import prisma from '../lib/prisma';
import { getLicenseStatus } from './license.service';
import { logger } from '../lib/logger';
import { prop } from '../utils/unknown';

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
  };
}

const ENGINE_TIMEOUT_MS = 3000;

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

async function checkEngine(): Promise<{ up: boolean; version?: string }> {
  const pythonUrl = process.env.PYTHON_ENGINE_URL || 'http://python-engine:8000';
  try {
    const res = await fetch(`${pythonUrl}/health`, { signal: AbortSignal.timeout(ENGINE_TIMEOUT_MS) });
    if (!res.ok) return { up: false };
    const body: unknown = await res.json().catch(() => ({}));
    const version = prop(body, 'pymupdf_version');
    return { up: true, version: typeof version === 'string' ? `pymupdf ${version}` : undefined };
  } catch {
    return { up: false };
  }
}

export async function collectHealth(): Promise<HealthReport> {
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

  const httpStatus = database === 'down' ? 503 : (!engine.up || !license.valid ? 207 : 200);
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
    },
  };
}
