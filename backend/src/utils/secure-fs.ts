import fs from 'fs';
import path from 'path';

/**
 * Permisos de lo que escribe el backend (auditoría B5): directorios 0700 y archivos 0600. Los PDF de
 * pacientes, la clave biométrica y los certificados solo los lee el usuario del servicio.
 */
export const PRIVATE_DIR_MODE = 0o700;
export const PRIVATE_FILE_MODE = 0o600;

/**
 * umask 077 para todo el proceso: cualquier archivo que creen el backend o sus librerías (multer, Prisma,
 * logs) nace sin permisos para el grupo ni para otros, aunque el código no indique `mode`.
 */
export function applyPrivateUmask(): void {
  try {
    process.umask(0o077);
  } catch {
    // En hilos de trabajo process.umask() no está disponible; el hilo principal ya lo fijó
  }
}

/** mkdir -p con 0700. Si el directorio final ya existía con otros permisos, se corrigen. */
export async function ensurePrivateDir(dir: string): Promise<void> {
  await fs.promises.mkdir(dir, { recursive: true, mode: PRIVATE_DIR_MODE });
  await fs.promises.chmod(dir, PRIVATE_DIR_MODE).catch(() => {});
}

export function ensurePrivateDirSync(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR_MODE });
  try { fs.chmodSync(dir, PRIVATE_DIR_MODE); } catch { /* sin permiso para cambiarlo: se avisa en el arranque */ }
}

/**
 * Avisos de arranque: copias `.env.bak.*` (las deja `migrate-secrets.sh` con los secretos en claro) y
 * archivos sensibles legibles por otros usuarios. No cambia nada: solo avisa a IT.
 */
export function findInsecureFiles(dirs: string[]): string[] {
  const warnings: string[] = [];
  const seen = new Set<string>();
  for (const dir of dirs.map(d => path.resolve(d))) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      const full = path.join(dir, name);
      if (/^\.env\.bak\./.test(name)) {
        warnings.push(`Existe ${full}: copia del .env con secretos en claro. Bórrela cuando haya comprobado que todo funciona.`);
      } else if (name === '.env' || name === 'license.key') {
        try {
          if ((fs.statSync(full).mode & 0o077) !== 0) {
            warnings.push(`${full} es legible por otros usuarios del sistema: ejecute chmod 600 ${full}.`);
          }
        } catch {
          // no se puede leer: nada que avisar
        }
      }
    }
  }
  return warnings;
}
