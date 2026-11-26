import { PrismaClient } from '@prisma/client';
import { withTenantFilter } from '../middlewares/tenant-filter';
import path from 'path';

let dbOptions = {};

if (process.env.STANDALONE_MODE === 'true') {
  // En pkg, Prisma busca el dev.db dentro del snapshot (read-only).
  // Forzamos a usar el dev.db real del disco físico usando una ruta absoluta.
  // Reemplazamos contrabarras por barras normales para que SQLite lo parsee bien en la URL
  const dbPath = path.join(process.cwd(), 'prisma', 'dev.db').replace(/\\/g, '/');
  dbOptions = {
    datasources: {
      db: {
        url: `file:${dbPath}`
      }
    }
  };
}

// Crear una única instancia de PrismaClient
const prisma = new PrismaClient(dbOptions);

// Aplicar el middleware de filtrado de Tenant (Red de Seguridad)
withTenantFilter(prisma);

export default prisma;
