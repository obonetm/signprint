import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import { AppError } from '../errors';
import { agentDownloadsDir } from './agent-installer.service';

/**
 * Manifiesto de actualización del agente (PD-05, T-05.5a). Lo FIRMA la publicación (clave Ed25519 fuera del servidor:
 * `windows-agent/tools/sign-manifest.js`) y el servidor solo lo sirve: si se comprometiera el servidor, no podría
 * fabricar una actualización. El agente verifica la firma con la clave pública incrustada (T-05.5b).
 *
 * Archivo `agent-manifest.json` en el directorio de descargas: `{ "payload": "<JSON como texto>", "signature": "<base64>" }`.
 * La firma es Ed25519 sobre los bytes UTF-8 EXACTOS de `payload` (sin canonicalizar, para evitar discrepancias).
 */
export const AGENT_MANIFEST_NAME = 'agent-manifest.json';

export const manifestPayloadSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/, 'versión X.Y.Z'),
  /** Ruta relativa al servidor (p. ej. /downloads/windows-agent.exe) */
  url: z.string().regex(/^\/[A-Za-z0-9._\-/]+$/, 'ruta relativa'),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().positive(),
  /** Actualización crítica: se aplica sin esperar a la ventana de mantenimiento */
  critical: z.boolean().optional(),
  publishedAt: z.string().optional(),
});
export type ManifestPayload = z.infer<typeof manifestPayloadSchema>;

const signedManifestSchema = z.object({
  payload: z.string().min(2).max(4096),
  signature: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).max(200),
});

/** Manifiesto firmado tal como lo publicó la release; 404 si no hay ninguno y 500 si el archivo no es válido. */
export async function readSignedManifest(): Promise<{ payload: string; signature: string }> {
  const file = path.join(agentDownloadsDir(), AGENT_MANIFEST_NAME);
  let raw: string;
  try {
    raw = await fs.promises.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new AppError('No hay manifiesto de actualización publicado.', 404, 'MANIFEST_NOT_FOUND');
    throw error;
  }
  try {
    const signed = signedManifestSchema.parse(JSON.parse(raw));
    manifestPayloadSchema.parse(JSON.parse(signed.payload));
    return signed;
  } catch {
    throw new AppError('El manifiesto de actualización publicado no es válido.', 500, 'MANIFEST_INVALID');
  }
}