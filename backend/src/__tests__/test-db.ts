// IMPORTAR EL PRIMERO en cada test: deja DATABASE_URL apuntando a una BD PostgreSQL propia, copiada de la
// plantilla migrada que crea global-setup.ts (T-02.2).
import crypto from 'crypto';
import { appDatabaseUrl, assertSafeName, databaseUrl, runAdminSql } from './pg-test-utils';

const template = process.env.TEST_TEMPLATE_DB;
const runId = process.env.TEST_RUN_ID;
if (!template || !runId) throw new Error('TEST_TEMPLATE_DB no definido: ¿falta globalSetup en jest.config.js?');

export const testDbName = assertSafeName(`clinicsign_t_${runId}_${process.pid}_${crypto.randomBytes(3).toString('hex')}`);
runAdminSql(`CREATE DATABASE ${testDbName} TEMPLATE ${assertSafeName(template)};`);
// La aplicación se conecta como clinicsign_app (RLS); los helpers preparan datos como administrador (sin RLS)
process.env.DATABASE_URL = appDatabaseUrl(testDbName);
process.env.TEST_ADMIN_DATABASE_URL = databaseUrl(testDbName);

/** La BD de cada archivo la borra global-teardown.ts al terminar la ejecución (se mantiene por compatibilidad). */
export function removeTestDb(): void {
  // Sin efecto: borrar aquí obligaría a esperar a que Prisma cierre sus conexiones en cada archivo.
}
