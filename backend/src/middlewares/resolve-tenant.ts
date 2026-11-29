import { Request, Response, NextFunction } from 'express';
import { runAsTenant, tenantStore } from '../lib/tenant-context';

import prisma from '../lib/prisma';
import { sendError } from '../errors';

/**
 * Middleware que resuelve el Tenant de cada petición.
 * 
 * Lee el header X-Tenant-Id, verifica que exista y esté activo,
 * y lo adjunta al request + AsyncLocalStorage para uso en Prisma.
 * 
 * Rutas excluidas: /api/tenants/login, /api/health (exacta)
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function resolveTenant() {
  const PUBLIC_PATHS = [
    '/api/tenants/login', 
    '/api/tenants/change-password',
    '/api/tenants/public', 
    '/api/tenants/default', 
    '/api/tenants/global-settings',
    '/api/agent/install.bat'
  ];

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    // Montado con app.use('/api', ...): req.path no incluye el prefijo, baseUrl sí
    const fullPath = req.baseUrl + req.path;

    // Permitir rutas públicas sin tenant. /api/health solo exacto: /api/health/details es de IT (B1)
    if (fullPath === '/api/health' || PUBLIC_PATHS.some(p => fullPath.startsWith(p))) {
      return next();
    }

    const tenantId = req.headers['x-tenant-id'] as string | undefined;

    if (!tenantId) {
      res.status(401).json({ 
        error: 'Acceso denegado: falta la cabecera X-Tenant-Id. Inicia sesión en un departamento primero.' 
      });
      return;
    }

    // Un id que no es un UUID no puede existir (y PostgreSQL lo rechazaría al fijar app.tenant_id)
    if (!UUID_RE.test(tenantId)) {
      res.status(401).json({ error: 'Departamento no encontrado.' });
      return;
    }

    try {
      // Con el contexto del propio departamento: la RLS solo le deja ver su fila (ADR-0011)
      const tenant = await runAsTenant(tenantId, () => prisma.tenant.findUnique({ where: { id: tenantId } }));

      if (!tenant) {
        res.status(401).json({ error: 'Departamento no encontrado.' });
        return;
      }

      if (!tenant.isActive) {
        res.status(403).json({ error: 'Este departamento está temporalmente desactivado. Contacte con soporte.' });
        return;
      }

      // Adjuntar tenantId al request para uso directo en controllers
      req.tenantId = tenant.id;
      req.tenantName = tenant.name;
      req.tenant = tenant;

      // Ejecutar el resto de la cadena dentro del contexto async del tenant
      tenantStore.run({ tenantId: tenant.id }, () => {
        next();
      });
    } catch (err) {
      sendError(res, err, 'Error interno al verificar el departamento.');
    }
  };
}
