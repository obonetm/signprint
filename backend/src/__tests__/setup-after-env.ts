// Cierra el cliente de la aplicación al terminar cada archivo de test. Los tests cierran el suyo (el administrador
// de helpers.ts), pero el de lib/prisma se crea aparte (ADR-0011) y, sin esto, cada archivo dejaría su pool de
// conexiones abierto hasta agotar las de PostgreSQL.
afterAll(async () => {
  if (!process.env.TEST_ADMIN_DATABASE_URL) return;   // archivo sin BD (no importa test-db)
  const { default: prisma } = await import('../lib/prisma');
  await prisma.$disconnect();
});
