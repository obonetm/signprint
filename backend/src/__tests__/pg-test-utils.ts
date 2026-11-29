import { execFileSync } from 'child_process';
import path from 'path';

/**
 * Utilidades de la BD PostgreSQL de los tests (T-02.2). TEST_DATABASE_URL apunta a la BD de mantenimiento
 * (`postgres`) de un servidor de pruebas: en local, el contenedor de `npm run db:test:up`; en la CI, el servicio
 * postgres del job. Cada archivo de test trabaja en su propia BD, copiada de una plantilla con las migraciones.
 */
export const DEFAULT_TEST_DATABASE_URL = 'postgresql://postgres:test@127.0.0.1:55432/postgres';

export const backendRoot = path.resolve(__dirname, '../..');
const prismaBin = path.join(backendRoot, 'node_modules', '.bin', 'prisma');

export function adminUrl(): string {
  return process.env.TEST_DATABASE_URL || DEFAULT_TEST_DATABASE_URL;
}

/** URL de la BD `name` en el mismo servidor que la de mantenimiento. */
export function databaseUrl(name: string): string {
  const url = new URL(adminUrl());
  url.pathname = `/${name}`;
  return url.toString();
}

/** Nombres generados por los propios tests: solo minúsculas, dígitos y guion bajo (van sin escapar al SQL). */
export function assertSafeName(name: string): string {
  if (!/^[a-z0-9_]{1,63}$/.test(name)) throw new Error(`Nombre de BD de test no válido: ${name}`);
  return name;
}

/** Ejecuta SQL en la BD de mantenimiento (CREATE/DROP DATABASE no admiten transacción ni parámetros). */
export function runAdminSql(sql: string): void {
  execFileSync(prismaBin, ['db', 'execute', '--url', adminUrl(), '--stdin'], {
    input: sql,
    cwd: backendRoot,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PRISMA_HIDE_UPDATE_MESSAGE: '1' },
  });
}
