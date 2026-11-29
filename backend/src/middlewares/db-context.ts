import { Request, Response, NextFunction } from 'express';
import { runAsSystem } from '../lib/tenant-context';

/**
 * Ejecuta el resto de la cadena como operación global (rol app_superadmin, ADR-0011). Solo para routers que cruzan
 * departamentos por diseño (login por slug, IT global, SuperAdmin, verificación pública); cada router comprueba
 * después su propia autenticación.
 */
export function systemContext(reason: string) {
  return (_req: Request, _res: Response, next: NextFunction): void => runAsSystem(reason, next);
}
