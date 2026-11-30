import fs from 'fs';
import path from 'path';
import prisma from '../lib/prisma';
import { getLicenseStatus } from './license.service';
import { logger } from '../lib/logger';
import { prop } from '../utils/unknown';
import { TEST_CERTIFICATE_SEAL_PATH } from './verification.service';
import { getTestCertificateAck } from './test-certificate-ack';
import { ENGINE_TIMEOUTS, engineFetch } from '../lib/engine-client';
import { checkClock, type ClockReport } from './clock.service';
import { serverCertificates, type ServerCertificates } from './server-certificates.service';
import { hasScreenTsa } from './installation-tsa.service';

/**
 * Estado del servicio (auditoría B1). El endpoint público solo devuelve `{ status }`; el detalle
 * (BD, motor, licencia, versiones) solo lo ve IT autenticado en `GET /api/health/details`.
 *
 * Códigos (los usa el healthcheck de docker-compose, que solo considera fallo un 5xx):
 *   200 ok · 207 degradado (motor caído, licencia no válida, certificado de pruebas, reloj desviado del NTP o
 *   certificado TLS autofirmado, ilegible o caducado: el contenedor sigue sano) · 503 sin BD.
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
    /**
     * T-03.6: deriva del reloj frente a los NTP del hospital (`NTP_SERVERS`). Es un aviso: `drift` degrada el estado
     * (207) pero no tira el servicio; `unreachable` (ningún NTP responde) y `not_configured` no lo degradan.
     */
    clock: ClockReport;
    /**
     * T-06.1 / T-06.5: certificado TLS del servidor (autofirmado, días que le quedan) y CA de agentes. Un TLS autofirmado,
     * ilegible o caducado, o una CA de agentes caducada, degradan el estado (207).
     */
    serverCertificates: ServerCertificates;
    versions: { backend: string; node: string; pythonEngine?: string };
    /**
     * SEC-9: el motor sella con su certificado autofirmado de pruebas (ENGINE_DEV_CERT) y cuántos documentos del
     * departamento se sellaron así (hay que volver a firmarlos, aunque el motor ya tenga un certificado real).
     */
    sealing: {
      testCertificate: boolean;
      /** Sellados así y aún sin revisar (los posteriores al último reconocimiento de IT) */
      testCertificateDocuments: number | null;
      /** Todos los sellados así, revisados o no */
      testCertificateDocumentsTotal: number | null;
      /** Último «dar por revisado» de IT (ISO), o null */
      acknowledgedAt: string | null;
      /** ADR-0017: TSA configurada (en la pantalla o en el motor) y documentos sellados sin sello de tiempo. No degrada el estado */
      tsa: TsaStatus;
    };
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

async function checkEngine(): Promise<{ up: boolean; version?: string; devCert: boolean; tsaEnv?: boolean }> {
  try {
    // Misma URL y clave que el resto de llamadas al motor (antes la URL por defecto era distinta: INT-1)
    const res = await engineFetch('/health', { method: 'GET', timeoutMs: ENGINE_TIMEOUTS.health });
    if (!res.ok) return { up: false, devCert: false };
    const body: unknown = await res.json().catch(() => ({}));
    // ADR-0008: el motor informa de sus bibliotecas PDF en `pdf_library` (el motor y el backend se despliegan juntos)
    const library = prop(body, 'pdf_library');
    const version = typeof library === 'string' ? library : undefined;
    const tsaEnv = prop(body, 'tsa_env');
    return { up: true, version, devCert: prop(body, 'dev_cert') === true, ...(typeof tsaEnv === 'boolean' ? { tsaEnv } : {}) };
  } catch {
    return { up: false, devCert: false };
  }
}

/** Documentos del departamento sellados con el certificado de pruebas (null si no se pudo contar). */
type TestCertificateCounts = { pending: number | null; total: number | null; acknowledgedAt: Date | null };

/** SEC-9: documentos del departamento sellados con el certificado de pruebas, en total y sin revisar. */
export async function countTestCertificateDocuments(tenantId: string): Promise<TestCertificateCounts> {
  try {
    const where = { tenantId, sealJson: { path: TEST_CERTIFICATE_SEAL_PATH, equals: true } };
    const acknowledgedAt = await getTestCertificateAck(tenantId);
    const total = await prisma.document.count({ where });
    const pending = acknowledgedAt
      ? await prisma.document.count({
        where: { ...where, OR: [{ signedAt: { gt: acknowledgedAt } }, { signedAt: null, createdAt: { gt: acknowledgedAt } }] },
      })
      : total;
    return { pending, total, acknowledgedAt };
  } catch (error) {
    logger.error({ err: error }, '[Health] No se pudieron contar los documentos sellados con el certificado de pruebas');
    return { pending: null, total: null, acknowledgedAt: null };
  }
}

/** ADR-0017: ¿hay TSA configurada? Y documentos del departamento sellados sin sello de tiempo, a la espera del posterior. */
export interface TsaStatus {
  /** null: no se sabe (motor caído y sin TSA en la pantalla) */
  configured: boolean | null;
  source: 'screen' | 'environment' | null;
  documentsWithoutTimestamp: number | null;
}

async function tsaStatus(tenantId: string | undefined, engine: { up: boolean; tsaEnv?: boolean }, dbUp: boolean): Promise<TsaStatus> {
  let screen: boolean | null = null;
  let pending: number | null = null;
  if (dbUp) {
    try {
      screen = await hasScreenTsa();
      if (tenantId) pending = await prisma.document.count({ where: { tenantId, lateTimestampPending: true } });
    } catch (error) {
      logger.error({ err: error }, '[Health] No se pudo leer el estado de la TSA');
    }
  }
  if (screen) return { configured: true, source: 'screen', documentsWithoutTimestamp: pending };
  if (engine.tsaEnv === true) return { configured: true, source: 'environment', documentsWithoutTimestamp: pending };
  const known = screen === false && engine.up && engine.tsaEnv === false;
  return { configured: known ? false : null, source: null, documentsWithoutTimestamp: pending };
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

  // En paralelo: el motor (máx. 3 s) y el NTP (máx. 2 s, con caché) no se suman al healthcheck de Docker (5 s)
  const [engine, clock] = await Promise.all([checkEngine(), checkClock()]);
  const license = getLicenseStatus();
  const tsa = await tsaStatus(tenantId, engine, database === 'up');
  const testCerts: TestCertificateCounts = tenantId && database === 'up'
    ? await countTestCertificateDocuments(tenantId)
    : { pending: null, total: null, acknowledgedAt: null };

  // SEC-9: sellar con el certificado de pruebas es un estado degradado (los PDF no tienen validez legal).
  // T-03.6: un reloj desviado por encima del umbral también (aviso, no caída: el healthcheck de Docker solo falla con 5xx)
  // T-06.1: un TLS autofirmado, ilegible o caducado (y una CA de agentes caducada), también
  const certs = serverCertificates();
  const certsDegraded = certs.tls.selfSigned || certs.tls.unreadable || certs.tls.level === 'expired' || certs.agentCa.level === 'expired';
  const httpStatus = database === 'down' ? 503 : (!engine.up || !license.valid || engine.devCert || clock.status === 'drift' || certsDegraded ? 207 : 200);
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
      clock,
      serverCertificates: certs,
      versions: { backend: readBackendVersion(), node: process.version, pythonEngine: engine.version },
      sealing: {
        testCertificate: engine.devCert,
        testCertificateDocuments: testCerts.pending,
        testCertificateDocumentsTotal: testCerts.total,
        acknowledgedAt: testCerts.acknowledgedAt?.toISOString() ?? null,
        tsa,
      },
    },
  };
}
