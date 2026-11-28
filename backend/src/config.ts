import dotenv from 'dotenv';
import { loadFileSecrets } from './secrets';
import { logger } from './lib/logger';
import { ConfigError, loadConfig } from './config-schema';
dotenv.config({ quiet: true });

/**
 * Arranque de la configuración (T-00.7a). El esquema, los valores por defecto y la lectura tipada están en
 * `config-schema.ts` (módulo puro); aquí solo están los efectos: cargar `.env`, resolver los secretos por archivo
 * (Docker secrets: NOMBRE_FILE=/run/secrets/...) y abortar el proceso si la configuración no es válida.
 *
 * Fail-fast: si falta una variable obligatoria (JWT_SECRET, SUPERADMIN_JWT_SECRET y, en producción,
 * ENGINE_API_KEY) o alguna tiene un valor no válido, se listan TODOS los problemas y el proceso termina con
 * código 1. app.ts importa este módulo el primero, antes de leer nada más.
 */
try {
  loadFileSecrets();
} catch (error) {
  logger.fatal(`❌ ERROR FATAL: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

function load() {
  try {
    return loadConfig(process.env);
  } catch (error) {
    if (error instanceof ConfigError) {
      logger.fatal('❌ ERROR FATAL: configuración no válida, el servidor no puede arrancar:');
      for (const issue of error.issues) logger.fatal(`❌ ${issue}`);
    } else {
      logger.fatal(`❌ ERROR FATAL: ${error instanceof Error ? error.message : String(error)}`);
    }
    return process.exit(1);
  }
}

const loaded = load();

export { config } from './config-schema';
export const JWT_SECRET: string = loaded.jwtSecret;
export const SUPERADMIN_JWT_SECRET: string = loaded.superadminJwtSecret;
