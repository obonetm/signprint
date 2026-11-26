import fs from 'fs';

/**
 * Secretos por archivo (Docker secrets). Cada secreto puede darse como variable de entorno (NOMBRE)
 * o como ruta a un archivo (NOMBRE_FILE, p. ej. /run/secrets/jwt_secret). Con archivos, el valor no
 * aparece en `docker inspect` ni en el entorno del contenedor. Si ambas existen, manda la variable
 * (útil en desarrollo).
 */
export const FILE_SECRETS = ['JWT_SECRET', 'SUPERADMIN_JWT_SECRET', 'CRYPTO_SECRET', 'ENGINE_API_KEY'] as const;

export function loadFileSecrets(
  env: NodeJS.ProcessEnv = process.env,
  names: readonly string[] = FILE_SECRETS
): void {
  for (const name of names) {
    const file = env[`${name}_FILE`]?.trim();
    if (!file || env[name]) continue;

    let value: string;
    try {
      value = fs.readFileSync(file, 'utf8').trim();
    } catch (error) {
      throw new Error(`No se pudo leer ${name}_FILE (${file}): ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!value) {
      throw new Error(`${name}_FILE (${file}) está vacío.`);
    }
    env[name] = value;
  }
}
