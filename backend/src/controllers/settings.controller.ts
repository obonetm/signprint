import { Request, Response } from 'express';

import prisma from '../lib/prisma';
import { DEFAULT_TENANT_SLUG, ROLES } from '../constants';
import { AGENT_KEY_SETTING, generateAgentKey, hasAgentKey } from '../services/agent-key.service';
import { SettingView, WRITABLE_SETTING_KEYS, viewSetting } from '../services/settings-security';
import { REQUIRE_PIN_SIGNED_DOCS_SETTING } from '../services/signed-docs-pin';
import { sendError } from '../errors';
import { audit } from '../services/audit.service';
import { logger } from '../lib/logger';
import { errorCode } from '../utils/unknown';
import { z } from 'zod';

/** PUT /api/settings/tenant-profile (CFG-5). `''` en logoUrl lo quita. */
const tenantProfileSchema = z.object({
  name: z.string().trim().min(1, 'El nombre del centro no puede estar vacío.').max(120, 'El nombre del centro admite 120 caracteres como máximo.').optional(),
  logoUrl: z.union([
    z.literal(''),
    z.string().max(500).regex(/^https?:\/\/[^\s"'<>]+$/, 'El logo debe ser una URL http(s) o una imagen PNG, JPEG o WebP.'),
    z.string().max(300_000, 'La imagen del logo es demasiado grande.').regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, 'El logo debe ser una URL http(s) o una imagen PNG, JPEG o WebP.'),
  ], { message: 'El logo debe ser una URL http(s) o una imagen PNG, JPEG o WebP.' }).optional(),
});

// GET /api/settings
export const getSettings = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = req.tenantId;
    const settings = await prisma.setting.findMany({
      where: { tenantId }
    });
    // Now we also return versions so the frontend can use them
    const role = req.currentUser?.role ?? '';
    const settingsObj = settings.reduce((acc, curr) => {
      if (curr.key === AGENT_KEY_SETTING) return acc; // el hash de la clave del agente no sale del servidor
      const view = viewSetting(curr, role);           // secretos enmascarados; no-IT solo ven los públicos
      if (view) acc[curr.key] = view;
      return acc;
    }, {} as Record<string, SettingView>);

    res.json(settingsObj);
  } catch (error: unknown) {
    logger.error({ err: error }, 'Error fetching settings');
    sendError(res, error, 'Error al obtener configuraciones');
  }
};

// PUT /api/settings/:key
export const updateSetting = async (req: Request, res: Response): Promise<void> => {
  const { key } = req.params;
  const { value, version } = req.body;

  if (key === AGENT_KEY_SETTING) {
    res.status(400).json({ error: 'La clave del agente solo se gestiona con POST /api/settings/agent-key.' });
    return;
  }

  if (!WRITABLE_SETTING_KEYS.has(key)) {
    res.status(400).json({ error: `Ajuste no permitido: ${key}` });
    return;
  }

  if (typeof value !== 'string' || value.length > 2000) {
    res.status(400).json({ error: 'El valor debe ser una cadena de texto (máx. 2000 caracteres)' });
    return;
  }

  if (key === REQUIRE_PIN_SIGNED_DOCS_SETTING && value !== 'true' && value !== 'false') {
    res.status(400).json({ error: 'El valor debe ser "true" o "false".' });
    return;
  }

  try {
    const tenantId = req.tenantId;
    const storedValue = value;

    if (key === 'center_name') {
      await prisma.tenant.update({
        where: { id: tenantId },
        data: { name: value }
      });
    }

    let setting;
    if (version !== undefined) {
      // Optimistic Concurrency Control for update
      try {
        setting = await prisma.setting.update({
          where: { 
            tenantId_key: { tenantId, key },
            version: Number(version)
          },
          data: { value: storedValue, version: { increment: 1 } }
        });
      } catch (error: unknown) {
        if (errorCode(error) === 'P2025') {
          // Si no existe el registro o no coincide la versión
          const existing = await prisma.setting.findUnique({ where: { tenantId_key: { tenantId, key } }});
          if (existing) {
             res.status(409).json({ error: 'Conflicto: La configuración fue modificada por otro usuario. Recargue.' });
             return;
          } else {
             // Es nuevo, lo creamos
             setting = await prisma.setting.create({
               data: { tenantId, key, value: storedValue }
             });
          }
        } else {
          throw error;
        }
      }
    } else {
      // Sin OCC
      setting = await prisma.setting.upsert({
        where: { tenantId_key: { tenantId, key } },
        update: { value: storedValue, version: { increment: 1 } },
        create: { tenantId, key, value: storedValue }
      });
    }

    // Solo la clave: el valor (que puede ser un secreto) nunca entra en la auditoría
    await audit({ tenantId, eventType: 'SETTING_CHANGED', operatorId: req.operatorId!, description: `Ajuste modificado: ${key}` });

    // Nunca se devuelve el valor guardado de un secreto
    res.json(viewSetting(setting, ROLES.IT) && { key: setting.key, ...viewSetting(setting, ROLES.IT) });
  } catch (error: unknown) {
    logger.error({ err: error }, 'Error updating setting');
    sendError(res, error, 'Error al actualizar configuración');
  }
};

// PUT /api/settings/tenant-profile
export const updateTenantProfile = async (req: Request, res: Response): Promise<void> => {
  // CFG-5: el nombre y el logo se sirven sin sesión en /api/tenants/global-settings: tipo y tamaño acotados,
  // y el logo solo como imagen en línea (PNG/JPEG/WebP; nunca SVG, que puede llevar scripts) o URL http(s)
  const parsed = tenantProfileSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos no válidos.', code: 'VALIDATION_ERROR' });
    return;
  }
  const { name, logoUrl } = parsed.data;

  try {
    const sistemasTenant = await prisma.tenant.findUnique({ where: { slug: DEFAULT_TENANT_SLUG } });
    if (!sistemasTenant) {
      res.status(404).json({ error: 'Default tenant no encontrado' });
      return;
    }

    if (name !== undefined) {
      await prisma.setting.upsert({
        where: { tenantId_key: { tenantId: sistemasTenant.id, key: 'global_center_name' } },
        update: { value: name },
        create: { tenantId: sistemasTenant.id, key: 'global_center_name', value: name }
      });
    }

    if (logoUrl !== undefined) {
      await prisma.setting.upsert({
        where: { tenantId_key: { tenantId: sistemasTenant.id, key: 'global_logo_url' } },
        update: { value: logoUrl },
        create: { tenantId: sistemasTenant.id, key: 'global_logo_url', value: logoUrl }
      });
    }

    await audit({
      tenantId: sistemasTenant.id,
      eventType: 'SETTING_CHANGED',
      operatorId: req.operatorId!,
      description: `Ajuste modificado: ${[name !== undefined && 'global_center_name', logoUrl !== undefined && 'global_logo_url'].filter(Boolean).join(', ') || '(ninguno)'}`,
    });

    res.json({ name, logoUrl });
  } catch (err) {
    logger.error({ err }, 'Error updating global profile');
    sendError(res, err, 'Error al actualizar perfil del centro');
  }
};

// GET /api/settings/agent-key → { configured }
export const getAgentKeyStatus = async (req: Request, res: Response): Promise<void> => {
  try {
    res.json({ configured: await hasAgentKey(req.tenantId) });
  } catch (error: unknown) {
    logger.error({ err: error }, 'Error consultando la clave del agente');
    sendError(res, error, 'Error al consultar la clave del agente');
  }
};

// POST /api/settings/agent-key → genera (o rota) la clave; se devuelve en claro UNA sola vez
export const rotateAgentKey = async (req: Request, res: Response): Promise<void> => {
  try {
    const agentKey = await generateAgentKey(req.tenantId);
    await audit({ tenantId: req.tenantId, eventType: 'SETTING_CHANGED', operatorId: req.operatorId!, description: 'Clave del agente de ingesta generada/rotada.' });
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({ agentKey });
  } catch (error: unknown) {
    logger.error({ err: error }, 'Error generando la clave del agente');
    sendError(res, error, 'Error al generar la clave del agente');
  }
};
