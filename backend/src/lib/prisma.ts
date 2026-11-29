import { PrismaClient } from '@prisma/client';
import { tenantFilter } from './tenant-filter';

// Una única instancia, con la red de seguridad por departamento (SPA-8: extensión de consultas, no $use).
// La BD es PostgreSQL (PD-02): DATABASE_URL la compone docker-entrypoint.sh a partir del Docker secret db_password.
const prisma = new PrismaClient().$extends(tenantFilter);

/** Tipo del cliente (con la extensión): el de las tareas de arranque y mantenimiento. */
export type DbClient = typeof prisma;

/** Cliente de las transacciones interactivas ($transaction(async tx => ...)) del cliente con la extensión. */
export type DbTx = Omit<typeof prisma, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>;

export default prisma;
