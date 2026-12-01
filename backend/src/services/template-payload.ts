import fs from 'fs';
import type { Request } from 'express';
import { AppError } from '../errors';
import { logger } from '../lib/logger';
import { MAX_EXPIRATION_HOURS, MIN_EXPIRATION_HOURS } from '../constants';
import { validateTemplatePolicies } from './evidence-policy';
import { validateTemplateSigners } from './signer-slots';
import { validateTemplateFields } from './template-fields';

/** Límites de las palabras clave de asignación automática (CFG-5): se comparan con el texto de cada PDF entrante. */
const MAX_KEYWORDS = 50;
const MAX_KEYWORD_LENGTH = 100;

/** Borra un archivo de uploads; que ya no exista no es un error. */
export async function removeUpload(absolutePath: string): Promise<void> {
  await fs.promises.unlink(absolutePath).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') logger.error({ err }, '[Templates] No se pudo borrar el PDF base de una plantilla');
  });
}

/** ROB-19: el PDF que multer guardó para una plantilla que finalmente no se crea o actualiza. */
export async function discardUpload(req: Pick<Request, 'file'>): Promise<void> {
  if (req.file?.path) await removeUpload(req.file.path);
}

/** Extrae reglas desde una cadena de palabras clave (separadas por comas). */
export function parseRules(keywords: unknown): { keyword: string }[] {
  if (typeof keywords !== 'string') throw new AppError('Las palabras clave deben ser texto separado por comas.', 400, 'VALIDATION_ERROR');
  const rules = keywords.split(',')
    .map(k => ({ keyword: k.trim() }))
    .filter(k => k.keyword.length > 0);
  if (rules.length > MAX_KEYWORDS) throw new AppError(`Como máximo ${MAX_KEYWORDS} palabras clave por plantilla.`, 400, 'VALIDATION_ERROR');
  if (rules.some(r => r.keyword.length > MAX_KEYWORD_LENGTH)) {
    throw new AppError(`Cada palabra clave admite ${MAX_KEYWORD_LENGTH} caracteres como máximo.`, 400, 'VALIDATION_ERROR');
  }
  return rules;
}

/** Extrae lista de palabras clave (para plantillas globales). Acepta cadena separada por comas o array de texto. */
export function parseKeywordList(keywords: unknown): string[] {
  if (keywords === undefined || keywords === null || keywords === '') return [];
  if (Array.isArray(keywords)) {
    const list = keywords.map(k => (typeof k === 'string' ? k.trim() : '')).filter(Boolean);
    if (list.length !== keywords.length) throw new AppError('Las palabras clave deben ser texto.', 400, 'VALIDATION_ERROR');
    if (list.length > MAX_KEYWORDS) throw new AppError(`Como máximo ${MAX_KEYWORDS} palabras clave por plantilla.`, 400, 'VALIDATION_ERROR');
    if (list.some(k => k.length > MAX_KEYWORD_LENGTH)) {
      throw new AppError(`Cada palabra clave admite ${MAX_KEYWORD_LENGTH} caracteres como máximo.`, 400, 'VALIDATION_ERROR');
    }
    return list;
  }
  return parseRules(keywords).map(r => r.keyword);
}

/** B3: llega como booleano (JSON) o como texto (multipart al subir el PDF base). undefined = no se cambia. */
export const parseRequireFullRead = (value: unknown): boolean | undefined =>
  value === undefined ? undefined : value === true || value === 'true';

/**
 * B6: horas de caducidad. undefined = no se cambia; '' o null = valor por defecto (12 h); si no, entero entre
 * MIN_EXPIRATION_HOURS y MAX_EXPIRATION_HOURS. Devuelve { value } o { error }.
 */
export const parseExpirationHours = (value: unknown): { value?: number | null; error?: string } => {
  if (value === undefined) return {};
  if (value === null || value === '') return { value: null };
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : NaN;
  if (!Number.isInteger(n) || n < MIN_EXPIRATION_HOURS || n > MAX_EXPIRATION_HOURS) {
    return { error: `La caducidad debe ser un número entero de horas entre ${MIN_EXPIRATION_HOURS} y ${MAX_EXPIRATION_HOURS}.` };
  }
  return { value: n };
};

/** Motivo por el que la plantilla no es válida, o null. No responde: así se puede limpiar antes de contestar. */
export const templatePayloadError = (name: unknown, schemaJson: unknown): string | null => {
  if (!name || typeof name !== 'string' || !name.trim() || !schemaJson) return 'El nombre y el schemaJson son obligatorios';
  // T-02.1d: la API recibe el JSON como texto (se guarda como jsonb); cualquier otro tipo se rechaza aquí
  if (typeof schemaJson !== 'string') return 'El schemaJson debe ser un texto JSON.';
  // A3: nivel mínimo de evidencia por firma
  // B1: rol de firmante y opcionalidad por firma
  return validateTemplatePolicies(schemaJson) ?? validateTemplateSigners(schemaJson) ?? validateTemplateFields(schemaJson) ?? null;
};
