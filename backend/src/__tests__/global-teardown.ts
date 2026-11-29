import { PrismaClient } from '@prisma/client';
import { adminUrl, assertSafeName } from './pg-test-utils';

// Borra la plantilla y las BD de cada archivo de test de esta ejecución. DROP DATABASE no puede ir dentro de
// una transacción ni de un bloque DO, así que se listan y se borran una a una (FORCE corta conexiones que queden).
export default async function globalTeardown() {
  const runId = process.env.TEST_RUN_ID;
  if (!runId) return;
  assertSafeName(runId);
  const admin = new PrismaClient({ datasourceUrl: adminUrl() });
  try {
    const rows = await admin.$queryRaw<{ datname: string }[]>`
      SELECT datname FROM pg_database WHERE datname LIKE ${`clinicsign\\_%${runId}%`}`;
    for (const { datname } of rows) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${assertSafeName(datname)} WITH (FORCE)`);
    }
  } finally {
    await admin.$disconnect();
  }
}
