import { Request, Response } from 'express';
import prisma from '../lib/prisma';
import { sendError } from '../errors';
import { logger } from '../lib/logger';

// GET /api/devices/mappings
export const getDeviceMappings = async (req: Request, res: Response) => {
  const tenantId = req.tenantId;
  if (!tenantId) return res.status(401).json({ error: 'Tenant no identificado' });

  try {
    const mappings = await prisma.deviceMapping.findMany({
      where: { tenantId },
      orderBy: { originPc: 'asc' }
    });

    // Also get all distinct originPcs from Documents to suggest them to the IT admin
    // In case an originPc has sent a document but is not mapped yet
    const rawOrigins = await prisma.document.findMany({
      where: { tenantId },
      select: { originPc: true },
      distinct: ['originPc']
    });

    const activeOrigins = rawOrigins.map((d: { originPc: string }) => d.originPc);

    res.json({ mappings, activeOrigins });
  } catch (error: unknown) {
    logger.error({ err: error }, 'Error fetching device mappings');
    sendError(res, error, 'Error obteniendo mapeo de dispositivos');
  }
};

// POST /api/devices/mappings
// Body: { originPc: string, kioskGroup: string }
export const upsertDeviceMapping = async (req: Request, res: Response) => {
  const tenantId = req.tenantId;
  if (!tenantId) return res.status(401).json({ error: 'Tenant no identificado' });

  const { originPc, kioskGroup, printerName } = req.body;
  
  if (!originPc || !kioskGroup) {
    return res.status(400).json({ error: 'Faltan campos obligatorios: originPc y kioskGroup' });
  }

  try {
    const mapping = await prisma.deviceMapping.upsert({
      where: {
        tenantId_originPc: { tenantId, originPc }
      },
      update: { kioskGroup, printerName: printerName || null },
      create: { tenantId, originPc, kioskGroup, printerName: printerName || null }
    });
    res.json(mapping);
  } catch (error: unknown) {
    logger.error({ err: error }, 'Error upserting device mapping');
    sendError(res, error, 'Error guardando configuración de dispositivo');
  }
};

// DELETE /api/devices/mappings/:originPc
export const deleteDeviceMapping = async (req: Request, res: Response) => {
  const tenantId = req.tenantId;
  if (!tenantId) return res.status(401).json({ error: 'Tenant no identificado' });

  const { originPc } = req.params;

  try {
    await prisma.deviceMapping.delete({
      where: {
        tenantId_originPc: { tenantId, originPc }
      }
    });
    res.json({ success: true });
  } catch (error: unknown) {
    logger.error({ err: error }, 'Error deleting device mapping');
    sendError(res, error, 'Error eliminando configuración de dispositivo');
  }
};
