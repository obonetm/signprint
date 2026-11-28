import { PrismaClient } from '@prisma/client';
import { tenantFilter } from './tenant-filter';
import path from 'path';
import { config } from '../config-schema';

let dbOptions = {};

if (config.isStandalone) {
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

// Una única instancia, con la red de seguridad por departamento (SPA-8: extensión de consultas, no $use)
const prisma = new PrismaClient(dbOptions).$extends(tenantFilter);

/** Tipo del cliente (con la extensión): el de las tareas de arranque y mantenimiento. */
export type DbClient = typeof prisma;

/** Cliente de las transacciones interactivas ($transaction(async tx => ...)) del cliente con la extensión. */
export type DbTx = Omit<typeof prisma, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>;

export default prisma;
