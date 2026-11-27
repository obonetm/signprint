import { detectDefaultCredentials, seedInitialData } from '../src/bootstrap/initial-data';
// El mismo cliente que la aplicación (sin departamento en el contexto, la red de seguridad no filtra)
import prisma from '../src/lib/prisma';

async function main() {
  const demo = process.env.SEED_DEMO === 'true';
  console.log(`[Seed] Datos iniciales${demo ? ' (MODO DEMO: credenciales fijas, no usar en producción)' : ''}...`);

  const generated = await seedInitialData(prisma, { log: (m) => console.log(`  ✓ ${m}`) });

  if (generated.length > 0) {
    console.log('\n======================================================================');
    console.log(' CREDENCIALES INICIALES — se muestran UNA sola vez. Guárdelas ahora.');
    console.log('======================================================================');
    for (const c of generated) {
      console.log(` ${c.label}${c.username ? ` [${c.username}]` : ''}: ${c.secret}`);
    }
    console.log(' Cámbielas desde el panel de IT tras el primer acceso.');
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
