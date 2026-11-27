import dotenv from 'dotenv';
import { loadFileSecrets } from './secrets';
import { logger } from './lib/logger';
import { validateEnv } from './lib/env-schema';
dotenv.config({ quiet: true });

// Secretos montados como archivos (Docker secrets): NOMBRE_FILE=/run/secrets/...
try {
  loadFileSecrets();
} catch (error) {
  logger.fatal(`❌ ERROR FATAL: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

// CFG-3: las variables opcionales con un valor no válido abortan el arranque (antes se ignoraban en silencio)
const envErrors = validateEnv(process.env);
if (envErrors.length > 0) {
  for (const e of envErrors) logger.fatal(`❌ ERROR FATAL: configuración no válida: ${e}`);
  process.exit(1);
}

const IS_PRODUCTION = process.env.NODE_ENV === 'production';

// Fail-Fast: Validar que el secreto JWT exista
if (!process.env.JWT_SECRET) {
  logger.fatal('❌ ERROR FATAL: No se ha definido JWT_SECRET en las variables de entorno.');
  logger.fatal('El servidor no puede arrancar de forma segura sin una clave criptográfica.');
  process.exit(1);
}
if (!process.env.SUPERADMIN_JWT_SECRET) {
  logger.fatal('❌ ERROR FATAL: No se ha definido SUPERADMIN_JWT_SECRET en las variables de entorno.');
  process.exit(1);
}

// El motor PDF solo acepta peticiones con esta clave (cabecera X-Engine-Key). En producción es obligatoria.
if (IS_PRODUCTION && !process.env.ENGINE_API_KEY) {
  logger.fatal('❌ ERROR FATAL: No se ha definido ENGINE_API_KEY (clave compartida con el motor PDF).');
  process.exit(1);
}

export const JWT_SECRET = process.env.JWT_SECRET;
export const SUPERADMIN_JWT_SECRET = process.env.SUPERADMIN_JWT_SECRET;
