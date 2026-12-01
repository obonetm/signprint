import { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';

import prisma from '../lib/prisma';
import { sendError } from '../errors';
import { logger } from '../lib/logger';
import { toJson } from '../lib/json-column';
import {
  discardUpload,
  parseExpirationHours,
  parseRequireFullRead,
  parseRules,
  removeUpload,
  templatePayloadError,
} from '../services/template-payload';

const UPLOADS_DIR = path.join(process.cwd(), 'uploads');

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
