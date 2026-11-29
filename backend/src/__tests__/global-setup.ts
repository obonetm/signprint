import { execFileSync } from 'child_process';
import crypto from 'crypto';
import path from 'path';
import { assertSafeName, backendRoot, databaseUrl, runAdminSql, TEST_APP_PASSWORD } from './pg-test-utils';

// Crea UNA vez una BD plantilla en PostgreSQL con todas las migraciones; cada archivo de test trabaja con una
// copia (CREATE DATABASE ... TEMPLATE, que copia los archivos y tarda décimas de segundo).
export default async function globalSetup() {
  const runId = crypto.randomBytes(4).toString('hex');
  const template = assertSafeName(`clinicsign_tpl_${runId}`);
  try {
    runAdminSql(`CREATE DATABASE ${template};`);
  } catch (err) {
    throw new Error(
      'No se puede conectar al PostgreSQL de los tests. Arráncalo con `npm run db:test:up` ' +
      '(o define TEST_DATABASE_URL). Detalle: ' + (err as Error).message,
    );
  }
  execFileSync(path.join(backendRoot, 'node_modules', '.bin', 'prisma'), ['migrate', 'deploy'], {
    cwd: backendRoot,
    env: { ...process.env, DATABASE_URL: databaseUrl(template), PRISMA_HIDE_UPDATE_MESSAGE: '1' },
    stdio: 'pipe',
  });
  // La migración 0002 crea el rol clinicsign_app sin contraseña (la fija db-migrate.sh en producción)
  runAdminSql(`ALTER ROLE clinicsign_app WITH LOGIN PASSWORD '${TEST_APP_PASSWORD}';`);
  process.env.TEST_TEMPLATE_DB = template;
  process.env.TEST_RUN_ID = runId;
}
