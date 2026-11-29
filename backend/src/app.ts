import { config } from './config';
import express from 'express';
import path from 'path';
import cors from 'cors';
import helmet from 'helmet';
import documentRoutes from './modules/documents/document.routes';
import templateRoutes from './routes/template.routes';
import userRoutes from './routes/user.routes';
import settingsRoutes from './routes/settings.routes';
import tenantRoutes from './routes/tenant.routes';
import globalUserRoutes from './routes/global-user.routes';
import deviceRoutes from './routes/device.routes';
import certificateRoutes from './routes/certificate.routes';
import telemetryRoutes from './routes/telemetry.routes';
import cryptoRoutes from './routes/crypto.routes';
import auditRoutes from './routes/audit.routes';
import { AppError, apiNotFoundHandler, errorHandler, requestIdMiddleware } from './errors';
import agentRoutes from './routes/agent.routes';
import verifyRoutes from './routes/verify.routes';
import apiV1Routes from './routes/api-v1.routes';
import dataSubjectRoutes from './routes/data-subject.routes';
import { agentDownloadsDir } from './services/agent-installer.service';
import { isPrivateNetworkOrigin, isSameHostOrigin } from './lib/origin-policy';
import { applyPrivateUmask } from './utils/secure-fs';
import { isLicenseReadOnly } from './services/license.service';
import { collectHealth, countTestCertificateDocuments } from './services/health.service';
import { acknowledgeTestCertificate } from './services/test-certificate-ack';
import { checkRole } from './middlewares/check-role';

// B5: todo lo que escriba el proceso (PDF, plantillas, certificados, claves) nace en 0600/0700
applyPrivateUmask();

export const app = express();
app.use(requestIdMiddleware);

// ── Seguridad (Fase 9) ──────────────────────────────────────────────────────
export const isStandalone = config.isStandalone;

// Detrás del proxy nginx (Docker) todas las peticiones llegan desde la IP del proxy; con 'trust proxy'
// Express toma la IP real de X-Forwarded-For y el limitador cuenta por cliente, no para todo el hospital.
// Por defecto: 1 salto en producción con proxy; false en standalone/desarrollo (sin proxy, XFF sería falsificable).
// TRUST_PROXY admite: true | false | nº de saltos | lista de IPs/subredes de confianza.
const trustProxyEnv = config.trustProxy;
const trustProxy: boolean | number | string =
  trustProxyEnv === undefined ? (config.isProduction && !isStandalone ? 1 : false)
  : trustProxyEnv === 'true' ? true
  : trustProxyEnv === 'false' ? false
  : /^\d+$/.test(trustProxyEnv) ? Number(trustProxyEnv)
  : trustProxyEnv;
app.set('trust proxy', trustProxy);

if (isStandalone) {
  // En modo Standalone (Red Local Wi-Fi sin HTTPS), desactivamos políticas que fuercen HTTPS o bloqueen orígenes no confiables
  app.use(helmet({
    contentSecurityPolicy: false,
    crossOriginOpenerPolicy: false,
    crossOriginResourcePolicy: false,
    crossOriginEmbedderPolicy: false,
    hsts: false
  }));
} else {
  app.use(helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" } // Permite servir PDFs desde /uploads al frontend
  }));
}

const envOrigins = config.corsOrigins;

const DEV_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost',
  'http://127.0.0.1'
];

// Producción con proxy: ALLOWED_ORIGINS si está definido. Standalone: desarrollo + ALLOWED_ORIGINS (B3).
export const allowedOrigins = config.isProduction && !isStandalone && envOrigins.length > 0
  ? envOrigins
  : [...DEV_ORIGINS, ...envOrigins];

/**
 * ¿Se admite este Origin de navegador? En standalone (sin proxy) además de la lista se aceptan los
 * orígenes de la red local privada, nunca uno cualquiera (B3). Lo usan CORS y Socket.io (server.ts).
 */
export function isOriginAllowed(origin: string): boolean {
  return allowedOrigins.includes(origin) || (isStandalone && isPrivateNetworkOrigin(origin));
}

const corsOptions = {
  origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
    // Permitir requests sin origin (ej. Postman o llamadas servidor a servidor) y orígenes permitidos
    if (!origin || isOriginAllowed(origin)) {
      callback(null, true);
    } else {
      // 403 en JSON (errorHandler), no un 500 con HTML
      callback(new AppError('Origen no autorizado.', 403, 'CORS_FORBIDDEN'));
    }
  },
  methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
  credentials: true
};

// Las peticiones POST de la SPA servida por el propio proxy llevan cabecera Origin igual
// al host de acceso; se permiten aunque ALLOWED_ORIGINS no esté configurado (nombre y, si el
// Host lo trae, también el puerto: ver isSameHostOrigin).
app.use(cors((req, callback) => {
  const origin = req.headers.origin;
  const sameHost = !!origin && isSameHostOrigin(origin, req.headers.host);
  callback(null, sameHost ? { ...corsOptions, origin: true } : corsOptions);
}));

import prisma from './lib/prisma';
// Cuerpo JSON (auditoría M7): 1 MB por defecto; 10 MB solo para la firma (imágenes base64 y vector
// biométrico). Por encima, body-parser lanza entity.too.large → 413 en errorHandler.
export const JSON_LIMIT_DEFAULT = '1mb';
export const JSON_LIMIT_SIGN = '10mb';
const SIGN_PATH = /^\/api\/documents\/[^/]+\/sign\/?$/i;   // Express enruta sin distinguir mayúsculas
const defaultJsonParser = express.json({ limit: JSON_LIMIT_DEFAULT });
const signJsonParser = express.json({ limit: JSON_LIMIT_SIGN });
app.use((req, res, next) =>
  (req.method === 'POST' && SIGN_PATH.test(req.path) ? signJsonParser : defaultJsonParser)(req, res, next));

import { resolveTenant } from './middlewares/resolve-tenant';

// ── Licencia no válida: modo solo lectura (B2) ──
// Se siguen sirviendo las lecturas y la autenticación (para poder consultar y descargar lo ya firmado);
// cualquier otra escritura se rechaza con 503 y un aviso, sin detener el servidor.
const READ_ONLY_ALLOWED_WRITES = new Set([
  '/api/users/login',
  '/api/users/logout',
  '/api/users/me/pin',
  '/api/tenants/login',
  '/api/tenants/change-password',
  '/api/superadmin/login',
  '/api/superadmin/change-password',
  '/api/telemetry',
]);
export const LICENSE_READ_ONLY_MESSAGE = 'La licencia del software no es válida: el sistema está en modo solo lectura. Contacte con IT o con el proveedor.';
app.use('/api', (req, res, next) => {
  if (!isLicenseReadOnly()) return next();
  res.setHeader('X-License-Status', 'invalid');
  const fullPath = (req.baseUrl + req.path).replace(/\/+$/, '').toLowerCase();
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || READ_ONLY_ALLOWED_WRITES.has(fullPath)) return next();
  res.status(503).json({ error: LICENSE_READ_ONLY_MESSAGE, code: 'LICENSE_READ_ONLY' });
});


import superadminRoutes from './routes/superadmin.routes';
import { systemContext } from './middlewares/db-context';
import { logger } from './lib/logger';
import { ROLES } from './constants';

// ── Rutas API ──
// Routers globales por diseño (ADR-0011): sus consultas usan el rol app_superadmin
app.use('/api/tenants', systemContext('login y gestión de departamentos'), tenantRoutes);
app.use('/api/global-users', systemContext('usuarios de IT global'), globalUserRoutes);
app.use('/api/superadmin', systemContext('SuperAdmin'), superadminRoutes);
// A6: verificación pública por CSV (sin sesión ni departamento)
app.use('/api/verify', systemContext('verificación pública por CSV'), verifyRoutes);
// D1: API v1 para el HIS: la clave de API fija el departamento (no usa X-Tenant-Id ni sesiones)
app.use('/api/v1', apiV1Routes);

// Aplicar middleware de resolución de tenant a todas las rutas protegidas
app.use('/api', resolveTenant());

app.use('/api/documents', documentRoutes);
app.use('/api/templates', templateRoutes);
app.use('/api/users', userRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/devices', deviceRoutes);
app.use('/api/certificate', certificateRoutes);
app.use('/api/telemetry', telemetryRoutes);
app.use('/api/crypto', cryptoRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/data-subject', dataSubjectRoutes);

// ── Estado del servicio (B1) ──
// Público (healthcheck de Docker, monitorización): solo { status }. 200 ok · 207 degradado · 503 sin BD.
app.get('/api/health', async (_req, res) => {
  const report = await collectHealth();
  res.status(report.httpStatus).json({ status: report.status });
});

// Detalle (BD, motor, licencia, versiones): solo IT autenticado (o SuperAdmin impersonando)
app.get('/api/health/details', checkRole([ROLES.IT]), async (req, res) => {
  const report = await collectHealth(req.tenantId);
  res.status(report.httpStatus).json({ status: report.status, ...report.details });
});

// SEC-9: IT da por revisados los documentos ya sellados con el certificado de pruebas (queda en la auditoría)
app.post('/api/health/test-certificate/ack', checkRole([ROLES.IT]), async (req, res, next) => {
  try {
    const { total } = await countTestCertificateDocuments(req.tenantId);
    await acknowledgeTestCertificate(req.tenantId, req.operatorId!, total ?? 0);
    const report = await collectHealth(req.tenantId);
    res.json({ sealing: report.details.sealing });
  } catch (error) {
    next(error);
  }
});

// Instalador del Agente Windows (Zero-Touch IT): URL validada, hash SHA-256 del ejecutable
app.use('/api/agent', agentRoutes);

// Ruta de descargas (Self-Service para instalación del Agente Windows)
app.use('/downloads', express.static(agentDownloadsDir()));

// Cualquier otra ruta /api responde 404 en JSON
app.use('/api', apiNotFoundHandler);

// ── Standalone Mode: Servir Frontend Estático ──
if (isStandalone) {
  const frontendPath = path.join(process.cwd(), '../frontend-tablet/dist');
  app.use(express.static(frontendPath));
  
  // SPA Fallback: Cualquier ruta no-API devuelve el index.html de React
  app.get('*', (req, res) => {
    if (!req.path.startsWith('/api')) {
      res.sendFile(path.join(frontendPath, 'index.html'));
    }
  });
  logger.info(`[Standalone] Sirviendo frontend estático desde: ${ frontendPath } `);
}

// Debe ser el ÚLTIMO middleware: traduce todos los errores a respuestas seguras
app.use(errorHandler);

export { prisma };
