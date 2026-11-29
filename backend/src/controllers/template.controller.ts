import { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';

import prisma from '../lib/prisma';
import { AppError, sendError } from '../errors';
import { logger } from '../lib/logger';
import { validateTemplatePolicies } from '../services/evidence-policy';
import { validateTemplateSigners } from '../services/signer-slots';
import { validateTemplateFields } from '../services/template-fields';
import { MAX_EXPIRATION_HOURS, MIN_EXPIRATION_HOURS } from '../constants';
import { toJson } from '../lib/json-column';

const UPLOADS_DIR = path.join(process.cwd(), 'uploads');

/** Borra un archivo de uploads; que ya no exista no es un error. */
async function removeUpload(absolutePath: string): Promise<void> {
  await fs.promises.unlink(absolutePath).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') logger.error({ err }, '[Templates] No se pudo borrar el PDF base de una plantilla');
  });
}

/** ROB-19: el PDF que multer guardó para una plantilla que finalmente no se crea. */
async function discardUpload(req: Request): Promise<void> {
  if (req.file?.path) await removeUpload(req.file.path);
}

/** Límites de las palabras clave de asignación automática (CFG-5): se comparan con el texto de cada PDF entrante. */
const MAX_KEYWORDS = 50;
const MAX_KEYWORD_LENGTH = 100;

// Helper: Extraer reglas desde una cadena de palabras clave (separadas por comas)
const parseRules = (keywords: unknown) => {
  // Antes un valor que no fuera texto rompía en .split (500) y no había límite de número ni de longitud
  if (typeof keywords !== 'string') throw new AppError('Las palabras clave deben ser texto separado por comas.', 400, 'VALIDATION_ERROR');
  const rules = keywords.split(',')
    .map(k => ({ keyword: k.trim() }))
    .filter(k => k.keyword.length > 0);
  if (rules.length > MAX_KEYWORDS) throw new AppError(`Como máximo ${MAX_KEYWORDS} palabras clave por plantilla.`, 400, 'VALIDATION_ERROR');
  if (rules.some(r => r.keyword.length > MAX_KEYWORD_LENGTH)) {
    throw new AppError(`Cada palabra clave admite ${MAX_KEYWORD_LENGTH} caracteres como máximo.`, 400, 'VALIDATION_ERROR');
  }
  return rules;
};

/** B3: llega como booleano (JSON) o como texto (multipart al subir el PDF base). undefined = no se cambia. */
const parseRequireFullRead = (value: unknown): boolean | undefined =>
  value === undefined ? undefined : value === true || value === 'true';

/**
 * B6: horas de caducidad. undefined = no se cambia; '' o null = valor por defecto (12 h); si no, entero entre
 * MIN_EXPIRATION_HOURS y MAX_EXPIRATION_HOURS. Devuelve { value } o { error }.
 */
const parseExpirationHours = (value: unknown): { value?: number | null; error?: string } => {
  if (value === undefined) return {};
  if (value === null || value === '') return { value: null };
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : NaN;
  if (!Number.isInteger(n) || n < MIN_EXPIRATION_HOURS || n > MAX_EXPIRATION_HOURS) {
    return { error: `La caducidad debe ser un número entero de horas entre ${MIN_EXPIRATION_HOURS} y ${MAX_EXPIRATION_HOURS}.` };
  }
  return { value: n };
};

/** Motivo por el que la plantilla no es válida, o null. No responde: así se puede limpiar antes de contestar. */
const templatePayloadError = (name: unknown, schemaJson: unknown): string | null => {
  if (!name || !schemaJson) return 'El nombre y el schemaJson son obligatorios';
  // T-02.1d: la API recibe el JSON como texto (se guarda como jsonb); cualquier otro tipo se rechaza aquí
  if (typeof schemaJson !== 'string') return 'El schemaJson debe ser un texto JSON.';
  // A3: nivel mínimo de evidencia por firma
  // B1: rol de firmante y opcionalidad por firma
  return validateTemplatePolicies(schemaJson) ?? validateTemplateSigners(schemaJson) ?? validateTemplateFields(schemaJson) ?? null;
};

// GET /api/templates
export const getTemplates = async (req: Request, res: Response) => {
  try {
    const tenantId = req.tenantId;
    const templates = await prisma.template.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      include: { rules: true }
    });
    return res.status(200).json(templates);
  } catch (error: unknown) {
    logger.error({ err: error }, 'Error en getTemplates');
    return sendError(res, error, 'Error al obtener las plantillas');
  }
};

// POST /api/templates
export const createTemplate = async (req: Request, res: Response) => {
  try {
    const { name, schemaJson, keywords, filenamePattern, requireFullRead } = req.body;

    // ROB-19: multer ya guardó el PDF; si la plantilla no se crea, se borra (antes de responder) para no dejarlo huérfano
    const payloadError = templatePayloadError(name, schemaJson);
    if (payloadError) {
      await discardUpload(req);
      return res.status(400).json({ error: payloadError });
    }
    const expiration = parseExpirationHours(req.body.expirationHours);
    if (expiration.error) {
      await discardUpload(req);
      return res.status(400).json({ error: expiration.error });
    }

    const tenantId = req.tenantId;

    const basePdfPath = req.file ? path.join(tenantId, 'templates', req.file.filename) : null;

    const template = await prisma.template.create({
      data: {
        tenantId,
        name,
        schemaJson: toJson(schemaJson), // validado arriba: texto JSON; la BD lo guarda como jsonb
        basePdfPath,
        filenamePattern: filenamePattern || null,
        requireFullRead: parseRequireFullRead(requireFullRead) ?? false,
        expirationHours: expiration.value ?? null,
        // Si hay keywords (separadas por comas), creamos las reglas correspondientes
        rules: keywords ? {
          create: parseRules(keywords)
        } : undefined
      },
      include: {
        rules: true
      }
    });

    return res.status(201).json(template);
  } catch (error: unknown) {
    await discardUpload(req);
    logger.error({ err: error }, 'Error en createTemplate');
    return sendError(res, error, 'Error al crear la plantilla');
  }
};

export const updateTemplate = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { name, schemaJson, keywords, filenamePattern, version, requireFullRead } = req.body;
    const fullRead = parseRequireFullRead(requireFullRead);

    const payloadError = templatePayloadError(name, schemaJson);
    if (payloadError) return res.status(400).json({ error: payloadError });
    const expiration = parseExpirationHours(req.body.expirationHours);
    if (expiration.error) return res.status(400).json({ error: expiration.error });

    const tenantId = req.tenantId;

    // Todo en una transacción: si la versión no coincide no se tocan las reglas.
    const result = await prisma.$transaction(async (tx) => {
      const { count } = await tx.template.updateMany({
        where: {
          id,
          tenantId,
          // Optimistic Concurrency Control: we require the version to match
          ...(version !== undefined ? { version: Number(version) } : {})
        },
        data: {
          name,
          schemaJson: toJson(schemaJson),
          filenamePattern: filenamePattern || null,
          ...(fullRead !== undefined ? { requireFullRead: fullRead } : {}),
          ...(expiration.value !== undefined ? { expirationHours: expiration.value } : {}),
          version: { increment: 1 }
        }
      });

      if (count === 0) {
        const exists = await tx.template.findFirst({ where: { id, tenantId }, select: { id: true } });
        return exists ? 'CONFLICT' : 'NOT_FOUND';
      }

      // Reemplazar reglas antiguas por las nuevas
      await tx.templateRule.deleteMany({ where: { templateId: id } });
      if (keywords) {
        await tx.templateRule.createMany({
          data: parseRules(keywords).map(r => ({ ...r, templateId: id }))
        });
      }

      return tx.template.findFirst({ where: { id, tenantId }, include: { rules: true } });
    });

    if (result === 'NOT_FOUND') {
      return res.status(404).json({ error: 'Plantilla no encontrada o no pertenece a este departamento.' });
    }
    if (result === 'CONFLICT') {
      return res.status(409).json({ error: 'Conflicto: La plantilla fue modificada por otro usuario. Recargue los datos.' });
    }

    return res.status(200).json(result);
  } catch (error: unknown) {
    logger.error({ err: error }, 'Error en updateTemplate');
    return sendError(res, error, 'Error al actualizar la plantilla');
  }
};

export const deleteTemplate = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const tenantId = req.tenantId;
    const existing = await prisma.template.findFirst({ where: { id, tenantId }, select: { basePdfPath: true } });
    const { count } = await prisma.template.deleteMany({
      where: { id, tenantId }
    });
    if (count === 0) {
      return res.status(404).json({ error: 'Plantilla no encontrada o no pertenece a este departamento.' });
    }
    // ROB-19: el PDF base de la plantilla no se queda huérfano en disco
    const rel = existing?.basePdfPath;
    if (rel && !rel.includes('..')) await removeUpload(path.join(UPLOADS_DIR, rel));
    return res.status(204).send();
  } catch (error: unknown) {
    logger.error({ err: error }, 'Error en deleteTemplate');
    return sendError(res, error, 'Error al eliminar la plantilla');
  }
};

/**
 * GET /api/templates/:id/download
 * Descarga el PDF base de la plantilla.
 */
export const downloadTemplate = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const tenantId = req.tenantId;
    const template = await prisma.template.findUnique({ 
      where: { id, tenantId } 
    });

    if (!template || !template.basePdfPath) {
      return res.status(404).json({ error: 'Plantilla no encontrada o sin PDF base.' });
    }

    const absolutePath = path.join(process.cwd(), 'uploads', template.basePdfPath);

    if (!fs.existsSync(absolutePath)) {
      return res.status(404).json({ error: 'El archivo físico no existe en el servidor.' });
    }

    return res.sendFile(absolutePath);
  } catch (error: unknown) {
    logger.error({ err: error }, 'Error en downloadTemplate');
    return sendError(res, error, 'Error interno al intentar descargar la plantilla.');
  }
};
