import path from 'path';
import { randomUUID } from 'crypto';
import { ensurePrivateDir } from './secure-fs';
import { prop } from './unknown';
import { decodeJson } from '../lib/json-column';

const UPLOADS_DIR = path.join(process.cwd(), 'uploads');

/** Nombre en disco de un PDF firmado: solo un UUID, sin datos del paciente (M9-a). */
export const SIGNED_FILENAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_firmado\.pdf$/;

export class FilenameUtils {
  /**
   * Ruta del PDF firmado: `<tenantId>/completed/AAAA/MM/<uuid>_firmado.pdf`.
   * No usa el nombre original, los metadatos ni el patrón de la plantilla: esos datos
   * solo forman el nombre de descarga (`downloadFilename`), que nunca se escribe en disco.
   */
  static async generateSignedFilename(tenantId: string, now: Date = new Date()): Promise<{ signedRelPath: string; signedFullPath: string; completedDir: string }> {
    const year = now.getFullYear().toString();
    const month = String(now.getMonth() + 1).padStart(2, '0');

    const completedDir = path.join(UPLOADS_DIR, tenantId, 'completed', year, month);
    await ensurePrivateDir(completedDir); // B5: PDF de pacientes solo para el usuario del servicio

    const signedFilename = `${randomUUID()}_firmado.pdf`;
    const signedFullPath = path.join(completedDir, signedFilename);
    const signedRelPath = path.join(tenantId, 'completed', year, month, signedFilename);

    return { signedRelPath, signedFullPath, completedDir };
  }

  /**
   * Nombre legible para la descarga (cabecera Content-Disposition), calculado al servir.
   * Aplica el patrón de la plantilla ([DNI], [NOMBRE]…) si lo hay; si no, el nombre original.
   */
  static downloadFilename(document: { filename?: string | null; extractedMetadata?: unknown; signedPdfPath?: string | null; template?: { filenamePattern?: string | null } | null }): string {
    const parsedName = path.parse(document.filename || 'documento.pdf').name;
    let baseFilename = parsedName;

    // jsonb (T-02.1d): llega ya decodificado; la marca de la purga RGPD es una cadena y no da datos
    const metadataJson: unknown = document.extractedMetadata ? decodeJson(document.extractedMetadata) : null;

    const pattern = document.template?.filenamePattern;
    if (pattern) {
      const value = (key: string): string => {
        const v = prop(metadataJson, key);
        return typeof v === 'string' ? v : '';
      };
      const generatedName = pattern
        .replace(/\[DNI\]/gi, value('DNI'))
        .replace(/\[APELLIDO1\]/gi, value('APELLIDO1'))
        .replace(/\[APELLIDO2\]/gi, value('APELLIDO2'))
        .replace(/\[NOMBRE\]/gi, value('NOMBRE'))
        .replace(/\[NHC\]/gi, value('NHC'))
        .replace(/\s+/g, ' ')
        .replace(/- -/g, '-')
        .trim();
      if (generatedName.length > 0) baseFilename = generatedName;
    }

    // Sin separadores de ruta, comillas ni caracteres de control (la cabecera no admite CR/LF)
    // eslint-disable-next-line no-control-regex -- se quitan a propósito los caracteres de control
    baseFilename = baseFilename.replace(/[/\\"\x00-\x1f\x7f]/g, '_').trim().slice(0, 150) || 'documento';
    return document.signedPdfPath ? `${baseFilename}_firmado.pdf` : `${baseFilename}.pdf`;
  }

  /** Valor de Content-Disposition con alternativa ASCII y `filename*` UTF-8 (RFC 6266 / 5987). */
  static contentDisposition(filename: string, type: 'inline' | 'attachment' = 'inline'): string {
    const ascii = filename.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').replace(/["\\%]/g, '_') || 'documento.pdf';
    const encoded = encodeURIComponent(filename).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
  }
}
