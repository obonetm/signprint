import { Template, TemplateRule } from '@prisma/client';
import { spawn } from 'child_process';

import { logger } from '../lib/logger';

/** Memoria máxima (MB) del proceso que analiza el PDF. */
const PDF_TEXT_MAX_MEMORY_MB = 256;
/** Tope de la salida del proceso (texto de las primeras páginas). */
const PDF_TEXT_MAX_OUTPUT = 10 * 1024 * 1024;

// Se ejecuta en un PROCESO HIJO (`node -e`): recibe el PDF por stdin y escribe {text}|{error} en JSON por stdout.
// Antes era un worker_thread, pero terminar un hilo con el módulo nativo de pdf-parse cargado tumbaba el
// servidor entero (0xC0000005 en Windows, Fase 0). Un proceso aparte se puede matar sin riesgo y aísla mejor
// un PDF malicioso (M7). Polyfills: pdfjs-dist requiere estas clases globales.
const PDF_TEXT_WORKER_SOURCE = `
for (const name of ['DOMMatrix', 'ImageData', 'Path2D']) {
  if (typeof globalThis[name] === 'undefined') globalThis[name] = class {};
}
const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', async () => {
  const out = (o) => process.stdout.write(JSON.stringify(o), () => process.exit(0));
  try {
    const { PDFParse } = require(process.env.CLINICSIGN_PDF_PARSE_PATH);
    const pdf = new PDFParse({ data: new Uint8Array(Buffer.concat(chunks)) });
    const result = await pdf.getText({ first: Number(process.env.CLINICSIGN_PDF_MAX_PAGES) });
    out({ text: (result && result.text) || '' });
  } catch (e) {
    out({ error: String((e && e.message) || e) });
  }
});
`;

export interface TemplateWithRules extends Template {
  rules: TemplateRule[];
}

/**
 * Servicio de Inteligencia de Documentos
 * 
 * Centraliza la lógica de análisis de texto para:
 * 1. Extraer el texto de un Buffer de PDF
 * 2. Buscar coincidencias con plantillas (Auto-matching)
 * 3. Extraer metadatos del paciente (DNI, NHC, Nombre)
 */
export class DocumentIntelligenceService {
  
  /** Tiempo máximo de la extracción de texto (auditoría M7). Configurable con PDF_TEXT_TIMEOUT_MS. */
  static get textTimeoutMs(): number {
    return positiveInt(process.env.PDF_TEXT_TIMEOUT_MS, 15_000);
  }

  /** Solo se analizan las primeras páginas: los datos del paciente y las palabras clave están al principio. */
  static get textMaxPages(): number {
    return positiveInt(process.env.PDF_TEXT_MAX_PAGES, 10);
  }

  /** Código del proceso de análisis; sustituible en los tests para simular un análisis que no termina. */
  static workerSource = PDF_TEXT_WORKER_SOURCE;

  /**
   * Extrae el texto de un PDF a partir de un Buffer.
   * El PDF viene de fuera (agente de impresión): pdf.js lo analiza en un proceso hijo con memoria limitada,
   * tope de páginas, tiempo máximo y sin los secretos del entorno, para que un PDF malicioso no bloquee ni
   * tumbe el proceso principal. Tolerante a fallos: devuelve un string vacío si el PDF está corrupto, es una
   * imagen plana o el análisis supera el tiempo (el documento se acepta entonces sin metadatos).
   */
  static parsePdfText(buffer: Buffer): Promise<string> {
    const timeoutMs = this.textTimeoutMs;
    return new Promise((resolve) => {
      let settled = false;
      const output: Buffer[] = [];
      let outputBytes = 0;

      let child: ReturnType<typeof spawn>;
      const finish = (text: string, warning?: string, detail?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (warning) logger.warn(detail === undefined ? {} : { err: detail }, `[DocumentIntelligence] ${warning}`);
        if (child && child.exitCode === null) child.kill('SIGKILL');
        resolve(text);
      };
      const timer = setTimeout(
        () => finish('', `Extracción de texto cancelada tras ${timeoutMs} ms: el documento se acepta sin metadatos.`),
        timeoutMs
      );

      try {
        child = spawn(process.execPath, [`--max-old-space-size=${PDF_TEXT_MAX_MEMORY_MB}`, '-e', this.workerSource], {
          // Entorno mínimo: el proceso que toca el PDF no hereda secretos (JWT, CRYPTO_SECRET, claves…)
          env: {
            CLINICSIGN_PDF_PARSE_PATH: require.resolve('pdf-parse'),
            CLINICSIGN_PDF_MAX_PAGES: String(this.textMaxPages),
            ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
            ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
          },
          stdio: ['pipe', 'pipe', 'ignore'],
          windowsHide: true,
        });
      } catch (error) {
        finish('', 'No se pudo iniciar el análisis del PDF:', error);
        return;
      }

      child.on('error', (error) => finish('', 'Fallo al extraer texto del PDF:', error));
      child.stdout?.on('data', (chunk: Buffer) => {
        outputBytes += chunk.length;
        if (outputBytes > PDF_TEXT_MAX_OUTPUT) finish('', 'El análisis del PDF devolvió demasiado texto: se descarta.');
        else output.push(chunk);
      });
      // Se decide por la salida, no por el código de salida: el proceso puede cerrar con error al liberar
      // el módulo nativo después de haber escrito el resultado
      child.on('close', (code) => {
        let msg: { text?: unknown; error?: unknown } | null = null;
        try {
          msg = JSON.parse(Buffer.concat(output).toString('utf8'));
        } catch {
          msg = null;
        }
        if (msg && typeof msg.text === 'string') finish(msg.text);
        else if (msg && msg.error !== undefined) finish('', 'Fallo al extraer texto del PDF:', String(msg.error));
        else finish('', `El análisis del PDF terminó sin resultado (código ${code}).`);
      });
      child.stdin?.on('error', () => { /* el proceso terminó antes de leer todo: lo informa 'close' */ });
      child.stdin?.end(buffer);
    });
  }

  /**
   * Busca la plantilla que mejor coincida con el texto extraído.
   * - 1 palabra clave requerida si la plantilla solo tiene 1.
   * - Mínimo 2 aciertos si tiene múltiples.
   * - Desempate por porcentaje de coincidencia.
   */
  static findMatchingTemplate(text: string, templates: TemplateWithRules[]): { template: TemplateWithRules; reason: string } | null {
    if (!text || text.trim().length === 0) return null;

    const normalizedText = this.normalizeText(text);
    let bestMatch: { template: TemplateWithRules; matches: number; totalKeywords: number; percentage: number } | null = null;

    for (const template of templates) {
      const keywords = template.rules
        .map(r => r.keyword)
        .filter((k): k is string => k !== null && k.trim().length > 0);

      if (keywords.length === 0) continue;

      let matchCount = 0;
      for (const kw of keywords) {
        if (normalizedText.includes(this.normalizeText(kw))) {
          matchCount++;
        }
      }

      const minRequired = keywords.length === 1 ? 1 : 2;
      
      if (matchCount >= minRequired) {
        const percentage = matchCount / keywords.length;

        if (!bestMatch || percentage > bestMatch.percentage || (percentage === bestMatch.percentage && matchCount > bestMatch.matches)) {
          bestMatch = { template, matches: matchCount, totalKeywords: keywords.length, percentage };
        }
      }
    }

    if (bestMatch) {
      return { 
        template: bestMatch.template, 
        reason: `Asignación automática (${bestMatch.matches}/${bestMatch.totalKeywords} palabras clave).` 
      };
    }

    return null;
  }

  /**
   * Extrae los datos del paciente (DNI, NHC, Apellidos, Nombre).
   * Genera un string seguro concatenado (ej: 12345678Z_MARTINEZ_SANCHEZ_NHC20810510)
   * 
   * Expresiones regulares trilingües (Catalán, Español, Inglés):
   */
  static extractPatientData(text: string): string | null {
    // Mitigación de ReDoS: Limitar drásticamente la cantidad de texto a evaluar (primeros 5000 caracteres)
    const safeText = text.substring(0, 5000);

    type PatientField = 'DNI' | 'APELLIDO1' | 'APELLIDO2' | 'NOMBRE' | 'NHC';
    const data: Record<PatientField, string> & { raw?: string } = {
      DNI: '',
      APELLIDO1: '',
      APELLIDO2: '',
      NOMBRE: '',
      NHC: ''
    };

    const PATTERNS: Array<{ key: PatientField; regex: RegExp; sanitize: boolean }> = [
      { key: 'DNI', regex: /(?:DNI|NIF|ID|Passport|SSN)\s+([0-9]{8}[A-Z]|[A-Z0-9]{5,20})/i, sanitize: true },
      { key: 'APELLIDO1', regex: /(?:Primer cognom|Primer apellido|Last name|Surname|Family name)[\s:]+([a-zA-ZáéíóúÁÉÍÓÚñÑ\-\s]{1,40})/i, sanitize: true },
      { key: 'APELLIDO2', regex: /(?:Segon cognom|Segundo apellido|Second last name)[\s:]+([a-zA-ZáéíóúÁÉÍÓÚñÑ\-\s]{1,40})/i, sanitize: true },
      { key: 'NOMBRE', regex: /(?:Nom|Nombre|First name|Given name)[\s:]+([a-zA-ZáéíóúÁÉÍÓÚñÑ\-\s]{1,40})/i, sanitize: true },
      { key: 'NHC', regex: /(?:NHC|MRN|Patient ID|Record Number|Medical Record Number)[\s:]+(\d{1,20})/i, sanitize: false }
    ];

    PATTERNS.forEach(({ key, regex, sanitize }) => {
      const match = safeText.match(regex);
      if (match && match[1]) {
        data[key] = sanitize ? this.sanitizeForFilename(match[1]) : match[1];
      }
    });

    // Si todo está vacío, retornar null
    if (!data.DNI && !data.APELLIDO1 && !data.APELLIDO2 && !data.NOMBRE && !data.NHC) {
      return null;
    }

    // Construir también un string raw para fallback
    const parts = [];
    if (data.DNI) parts.push(data.DNI);
    if (data.APELLIDO1) parts.push(data.APELLIDO1);
    if (data.APELLIDO2) parts.push(data.APELLIDO2);
    if (data.NOMBRE) parts.push(data.NOMBRE);
    if (data.NHC) parts.push(`NHC${data.NHC}`);
    data.raw = parts.join('_').replace(/\s+/g, '');

    return JSON.stringify(data);
  }

  /**
   * Helper para sanitizar strings y asegurar que son seguros para nombres de archivo
   */
  private static sanitizeForFilename(str: string): string {
    return str
      .trim()
      .replace(/[^a-zA-Z0-9ÁÉÍÓÚáéíóúÑñ]/g, ''); // Deja solo alfanuméricos
  }

  /**
   * Normaliza el texto para búsquedas (minúsculas, sin acentos, y espacios simples)
   */
  private static normalizeText(text: string): string {
    return text
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "") 
      .replace(/\s+/g, " ") 
      .trim();
  }
}

function positiveInt(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}
