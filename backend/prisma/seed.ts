import { detectDefaultCredentials, seedInitialData } from '../src/seed/initial-data';
// El mismo cliente que la aplicación (sin departamento en el contexto, la red de seguridad no filtra)
import prisma from '../src/lib/prisma';

// T-09.1: este script NUNCA escribe secretos en el log. La configuración inicial se hace en /setup con el token de
// secrets/first_run_token (lo crea setup-install.sh y lo regenera scripts/first-run-token.sh --renew).
async function main() {
  const demo = process.env.SEED_DEMO === 'true';
  console.log(`[Seed] Datos iniciales${demo ? ' (MODO DEMO: credenciales fijas, no usar en producción)' : ''}...`);

  const { setupPending } = await seedInitialData(prisma, { log: (m) => console.log(`  ✓ ${m}`) });

  if (setupPending) {
    console.log('\n======================================================================');
    console.log(' CONFIGURACIÓN INICIAL PENDIENTE');
    console.log(' Abra https://<servidor>/setup e introduzca el token del archivo secrets/first_run_token');
    console.log(' (válido 1 hora desde que se generó; renovar: ./scripts/first-run-token.sh --renew).');
    console.log('======================================================================\n');
  }

  if (!demo) {
    const warnings = await detectDefaultCredentials(prisma);
    if (warnings.length > 0) {
      console.warn('\n⚠️  CREDENCIALES POR DEFECTO ACTIVAS — cámbielas de inmediato:');
      warnings.forEach((w) => console.warn(`   - ${w}`));
      console.warn('');
    }
  }

  console.log('[Seed] Completado.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
