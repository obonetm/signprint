#!/usr/bin/env node

const readline = require('readline');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

// Envolver rl.question en una promesa
const question = (query) => new Promise((resolve) => rl.question(query, resolve));

async function main() {
  console.log('\n======================================================');
  console.log('🚀 Asistente de Configuración Inicial - Clinical-Print-Sign');
  console.log('======================================================\n');

  // 1. Preguntas interactivas
  let port = await question('Introduce el puerto del servidor (Enter para 3000): ');
  port = port.trim() || '3000';

  let apiBaseUrl = await question('Introduce la URL Base de la API (ej. http://192.168.1.50): ');
  apiBaseUrl = apiBaseUrl.trim() || `http://localhost:${port}`;

  let standaloneStr = await question('¿Deseas activar el STANDALONE_MODE para red local? (y/N): ');
  const isStandalone = standaloneStr.trim().toLowerCase() === 'y';

  // 2. Autogeneración de Secretos
  console.log('\nGenerando secretos criptográficamente seguros...');
  const jwtSecret = crypto.randomBytes(64).toString('hex');
  console.log('✅ JWT_SECRET generado.');

  // 3. Generación del archivo .env
  const envContent = `# Configuración generada automáticamente por setup-tenant.js
# Infraestructura y Red
PORT=${port}
API_BASE_URL=${apiBaseUrl}
STANDALONE_MODE=${isStandalone}

# Seguridad y Criptografía
JWT_SECRET=${jwtSecret}

# Firma y TSA (Air-Gapped por defecto)
ENABLE_TSA=false
TSA_URL=https://timestamp.digicert.com

# Otras configuraciones por defecto
NODE_ENV=production
DATABASE_URL=file:./dev.db
PDF_ENGINE_URL=http://localhost:8000
DB_VOLUME_PATH=./volumes/db
UPLOADS_VOLUME_PATH=./volumes/uploads
SSL_CERTS_PATH=./volumes/certs
`;

  // Asumimos que el script se ejecuta desde la raíz o dentro de /scripts
  const rootDir = __dirname.endsWith('scripts') ? path.resolve(__dirname, '..') : process.cwd();
  
  // Guardamos el .env en la raíz para que docker-compose y el backend puedan usarlo
  const envPath = path.join(rootDir, '.env');
  fs.writeFileSync(envPath, envContent, { encoding: 'utf8', flag: 'w' });
  console.log(`✅ Archivo .env maestro creado con éxito en: ${envPath}`);

  // 4. Validación de Carpetas Core (Standalone/Local)
  const certsPath = path.join(rootDir, 'volumes', 'certs');
  const uploadsPath = path.join(rootDir, 'volumes', 'uploads');
  const dbPath = path.join(rootDir, 'volumes', 'db');

  console.log('\nVerificando estructura de directorios...');
  [certsPath, uploadsPath, dbPath].forEach(dir => {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      console.log(`📁 Creada carpeta core: ${path.relative(rootDir, dir)}/`);
    } else {
      console.log(`📂 La carpeta ya existe: ${path.relative(rootDir, dir)}/`);
    }
  });

  // 5. Mensaje de Éxito
  console.log('\n======================================================');
  console.log('🎉 ¡Configuración del Tenant completada con éxito!');
  console.log('======================================================');
  console.log('⚠️  PASOS FINALES ANTES DE INICIAR DOCKER:');
  console.log('1. Deposita el Certificado de Firma Digital de la clínica (.p12) en la carpeta "volumes/certs/"');
  console.log('2. Asegúrate de colocar el archivo "license.key" en la raíz del proyecto.');
  console.log('3. Levanta la infraestructura ejecutando:');
  console.log('   docker-compose up -d --build');
  console.log('======================================================\n');

  rl.close();
}

main().catch(err => {
  console.error('\\n❌ Error inesperado durante la configuración:', err);
  rl.close();
  process.exit(1);
});
