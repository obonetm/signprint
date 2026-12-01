import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import prisma from '../lib/prisma';
import { AppError } from '../errors';
import { logger } from '../lib/logger';
import { decodeJson, reuseJson, toJson } from '../lib/json-column';
import { runAsSystem } from '../lib/tenant-context';
import type { Prisma } from '@prisma/client';
import {
  parseExpirationHours,
  parseKeywordList,
  parseRequireFullRead,
  removeUpload,
  templatePayloadError,
} from './template-payload';

/**
 * Plantillas globales: SuperAdmin puede crearlas y editarlas directamente (con PDF base, campos, palabras clave,
 * caducidad y lectura obligatoria) o publicar una copia de la plantilla de un departamento. El IT de cualquier
 * departamento las importa como copia propia, independiente de la global.
 *
 * `GlobalTemplate` solo es accesible con el rol app_superadmin (ADR-0011): las rutas de SuperAdmin ya llevan ese
 * contexto; la lista e importación de IT leen la global con `runAsSystem` y crean la copia en su departamento.
 */
const UPLOADS_DIR = path.join(process.cwd(), 'uploads');
const GLOBAL_DIR = path.join('_global', 'templates');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function requireUuid(value: unknown, what: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw new AppError(`Falta o no es válido el identificador de ${what}.`, 400, 'VALIDATION_ERROR');
  return value;
}

/** Copia un PDF base (ruta relativa a uploads) a otra carpeta de uploads; null si no tenía PDF. */
async function copyPdf(fromRel: string | null, toDirRel: string): Promise<string | null> {
  if (!fromRel) return null;
  if (fromRel.includes('..') || path.isAbsolute(fromRel)) throw new AppError('Ruta del PDF base no válida.', 400, 'VALIDATION_ERROR');
  const toRel = path.join(toDirRel, `template-${Date.now()}-${crypto.randomBytes(8).toString('hex')}.pdf`);
  await fs.promises.mkdir(path.join(UPLOADS_DIR, toDirRel), { recursive: true, mode: 0o700 });
  try {
    await fs.promises.copyFile(path.join(UPLOADS_DIR, fromRel), path.join(UPLOADS_DIR, toRel));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new AppError('El PDF base de la plantilla no está en el servidor.', 409, 'TEMPLATE_PDF_MISSING');
    throw err;
  }
  return toRel;
}

async function removePdf(rel: string | null): Promise<void> {
  if (!rel || rel.includes('..') || path.isAbsolute(rel)) return;
  await fs.promises.unlink(path.join(UPLOADS_DIR, rel)).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') logger.error({ err }, '[GlobalTemplates] No se pudo borrar un PDF base');
  });
}

function decodeKeywords(raw: unknown): string[] {
  const decoded = decodeJson(raw);
  return Array.isArray(decoded) ? decoded.filter((k): k is string => typeof k === 'string' && k.length > 0) : [];
}

const TENANT_LIST_SELECT = { id: true, name: true, filenamePattern: true, createdAt: true, basePdfPath: true } as const;
const GLOBAL_LIST_SELECT = {
  id: true,
  name: true,
  filenamePattern: true,
  requireFullRead: true,
  expirationHours: true,
  keywords: true,
  version: true,
  createdAt: true,
  basePdfPath: true,
} as const;

type GlobalListRow = Prisma.GlobalTemplateGetPayload<{ select: typeof GLOBAL_LIST_SELECT }>;

function toGlobalSummary(row: GlobalListRow) {
  const { basePdfPath, keywords, ...rest } = row;
  return { ...rest, keywords: decodeKeywords(keywords), hasPdf: !!basePdfPath };
}

/** Lista de plantillas globales (sin los campos ni la ruta del PDF). Llamar con contexto app_superadmin. */
export async function listGlobalTemplates() {
  const rows = await prisma.globalTemplate.findMany({ orderBy: { name: 'asc' }, select: GLOBAL_LIST_SELECT });
  return rows.map(toGlobalSummary);
}

/** La misma lista para el IT de un departamento (lectura global por diseño). */
export function listGlobalTemplatesForTenant() {
  return runAsSystem('listar plantillas globales para importarlas', listGlobalTemplates);
}

/** Plantillas de un departamento, para elegir cuál publicar (contexto app_superadmin). */
export async function listTenantTemplates(tenantId: string) {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
  if (!tenant) throw new AppError('Departamento no encontrado', 404, 'TENANT_NOT_FOUND');
  const rows = await prisma.template.findMany({ where: { tenantId }, orderBy: { name: 'asc' }, select: TENANT_LIST_SELECT });
  return rows.map(({ basePdfPath, ...rest }) => ({ ...rest, hasPdf: !!basePdfPath }));
}

/** Detalle completo de una plantilla global para abrirla en el editor visual (contexto app_superadmin). */
export async function getGlobalTemplate(id: string) {
  const row = await prisma.globalTemplate.findUnique({ where: { id } });
  if (!row) throw new AppError('Plantilla global no encontrada.', 404, 'TEMPLATE_NOT_FOUND');
  const { basePdfPath, keywords, ...rest } = row;
  return {
    ...rest,
    hasPdf: !!basePdfPath,
    rules: decodeKeywords(keywords).map(keyword => ({ keyword })),
  };
}

/** Ruta absoluta validada del PDF base de una plantilla global (contexto app_superadmin). */
export async function getGlobalTemplatePdfPath(id: string): Promise<string> {
  const row = await prisma.globalTemplate.findUnique({ where: { id }, select: { basePdfPath: true } });
  if (!row || !row.basePdfPath) {
    throw new AppError('Plantilla global no encontrada o sin PDF base.', 404, 'TEMPLATE_NOT_FOUND');
  }
  if (row.basePdfPath.includes('..') || path.isAbsolute(row.basePdfPath)) {
    throw new AppError('Ruta del PDF base no válida.', 400, 'VALIDATION_ERROR');
  }
  const abs = path.join(UPLOADS_DIR, row.basePdfPath);
  if (!fs.existsSync(abs)) {
    throw new AppError('El archivo físico no existe en el servidor.', 404, 'TEMPLATE_PDF_MISSING');
  }
  return abs;
}

export interface GlobalTemplateInput {
  name?: unknown;
  schemaJson?: unknown;
  keywords?: unknown;
  filenamePattern?: unknown;
  requireFullRead?: unknown;
  expirationHours?: unknown;
  version?: unknown;
}

function parseGlobalInput(body: GlobalTemplateInput) {
  const payloadErr = templatePayloadError(body.name, body.schemaJson);
  if (payloadErr) throw new AppError(payloadErr, 400, 'VALIDATION_ERROR');
  const expiration = parseExpirationHours(body.expirationHours);
  if (expiration.error) throw new AppError(expiration.error, 400, 'VALIDATION_ERROR');
  const requireFullRead = parseRequireFullRead(body.requireFullRead);
  const keywords = body.keywords !== undefined ? parseKeywordList(body.keywords) : undefined;
  const filenamePattern = typeof body.filenamePattern === 'string' && body.filenamePattern.trim()
    ? body.filenamePattern.trim()
    : null;
  let version: number | undefined;
  if (body.version !== undefined && body.version !== '') {
    version = Number(body.version);
    if (!Number.isInteger(version) || version < 1) {
      throw new AppError('La versión de la plantilla no es válida.', 400, 'VALIDATION_ERROR');
    }
  }
  return {
    name: String(body.name).trim(),
    schemaJson: toJson(body.schemaJson as string),
    filenamePattern,
    requireFullRead,
    expirationHours: expiration.value,
    keywords,
    version,
  };
}

/** Crea directamente una plantilla global con todas las opciones del editor (contexto app_superadmin). */
export async function createGlobalTemplate(body: GlobalTemplateInput, file?: Express.Multer.File) {
  let parsed: ReturnType<typeof parseGlobalInput>;
  try {
    parsed = parseGlobalInput(body);
  } catch (err) {
    if (file?.path) await removeUpload(file.path);
    throw err;
  }

  const basePdfPath = file ? path.join(GLOBAL_DIR, file.filename) : null;
  try {
    const created = await prisma.globalTemplate.create({
      data: {
        name: parsed.name,
        schemaJson: parsed.schemaJson,
        basePdfPath,
        filenamePattern: parsed.filenamePattern,
        requireFullRead: parsed.requireFullRead ?? false,
        expirationHours: parsed.expirationHours ?? null,
        keywords: (parsed.keywords ?? []) as Prisma.InputJsonValue,
      },
      select: GLOBAL_LIST_SELECT,
    });
    return toGlobalSummary(created);
  } catch (err) {
    await removePdf(basePdfPath);
    throw err;
  }
}

/** Actualiza una plantilla global existente, con OCC por versión y reemplazo opcional del PDF base. */
export async function updateGlobalTemplate(id: string, body: GlobalTemplateInput, file?: Express.Multer.File) {
  let parsed: ReturnType<typeof parseGlobalInput>;
  try {
    parsed = parseGlobalInput(body);
  } catch (err) {
    if (file?.path) await removeUpload(file.path);
    throw err;
  }

  const newBasePdfPath = file ? path.join(GLOBAL_DIR, file.filename) : undefined;
  try {
    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.globalTemplate.findUnique({ where: { id }, select: { id: true, basePdfPath: true } });
      if (!existing) return { status: 'NOT_FOUND' as const };

      const { count } = await tx.globalTemplate.updateMany({
        where: { id, ...(parsed.version !== undefined ? { version: parsed.version } : {}) },
        data: {
          name: parsed.name,
          schemaJson: parsed.schemaJson,
          filenamePattern: parsed.filenamePattern,
          ...(parsed.requireFullRead !== undefined ? { requireFullRead: parsed.requireFullRead } : {}),
          ...(parsed.expirationHours !== undefined ? { expirationHours: parsed.expirationHours } : {}),
          ...(parsed.keywords !== undefined ? { keywords: parsed.keywords as Prisma.InputJsonValue } : {}),
          ...(newBasePdfPath !== undefined ? { basePdfPath: newBasePdfPath } : {}),
          version: { increment: 1 },
        },
      });
      if (count === 0) return { status: 'CONFLICT' as const };
      const updated = await tx.globalTemplate.findUniqueOrThrow({ where: { id }, select: GLOBAL_LIST_SELECT });
      return { status: 'OK' as const, updated, oldPdfPath: existing.basePdfPath };
    });

    if (result.status === 'NOT_FOUND') {
      await removePdf(newBasePdfPath ?? null);
      throw new AppError('Plantilla global no encontrada.', 404, 'TEMPLATE_NOT_FOUND');
    }
    if (result.status === 'CONFLICT') {
      await removePdf(newBasePdfPath ?? null);
      throw new AppError('Conflicto: La plantilla fue modificada por otro usuario. Recargue los datos.', 409, 'VERSION_CONFLICT');
    }

    if (newBasePdfPath !== undefined && result.oldPdfPath && result.oldPdfPath !== newBasePdfPath) {
      await removePdf(result.oldPdfPath);
    }
    return toGlobalSummary(result.updated);
  } catch (err) {
    if (err instanceof AppError) throw err;
    await removePdf(newBasePdfPath ?? null);
    throw err;
  }
}

/** Publica como global una copia de la plantilla `templateId` del departamento `tenantId` (contexto app_superadmin). */
export async function publishTemplate(tenantId: string, templateId: string) {
  const source = await prisma.template.findFirst({ where: { id: templateId, tenantId }, include: { rules: true } });
  if (!source) throw new AppError('Plantilla no encontrada en ese departamento.', 404, 'TEMPLATE_NOT_FOUND');
  const basePdfPath = await copyPdf(source.basePdfPath, GLOBAL_DIR);
  const keywords = source.rules.map(r => r.keyword).filter((k): k is string => Boolean(k));
  try {
    const created = await prisma.globalTemplate.create({
      data: {
        name: source.name,
        schemaJson: reuseJson(source.schemaJson),
        basePdfPath,
        filenamePattern: source.filenamePattern,
        requireFullRead: source.requireFullRead,
        expirationHours: source.expirationHours,
        keywords: keywords as Prisma.InputJsonValue,
      },
      select: GLOBAL_LIST_SELECT,
    });
    return toGlobalSummary(created);
  } catch (err) {
    await removePdf(basePdfPath);
    throw err;
  }
}

/** Retira una plantilla global y su PDF. Las copias ya importadas no cambian (contexto app_superadmin). */
export async function withdrawGlobalTemplate(id: string) {
  const existing = await prisma.globalTemplate.findUnique({ where: { id }, select: { basePdfPath: true } });
  if (!existing) throw new AppError('Plantilla global no encontrada.', 404, 'TEMPLATE_NOT_FOUND');
  await prisma.globalTemplate.delete({ where: { id } });
  await removePdf(existing.basePdfPath);
}

/** Importa una plantilla global en el departamento `tenantId` como plantilla propia (contexto de ese departamento). */
export async function importGlobalTemplate(tenantId: string, globalId: string) {
  const source = await runAsSystem('leer una plantilla global para importarla', () =>
    prisma.globalTemplate.findUnique({ where: { id: globalId } }));
  if (!source) throw new AppError('Plantilla global no encontrada.', 404, 'TEMPLATE_NOT_FOUND');
  const basePdfPath = await copyPdf(source.basePdfPath, path.join(tenantId, 'templates'));
  const keywords = decodeKeywords(source.keywords);
  try {
    return await prisma.template.create({
      data: {
        tenantId,
        name: source.name,
        schemaJson: reuseJson(source.schemaJson),
        basePdfPath,
        filenamePattern: source.filenamePattern,
        requireFullRead: source.requireFullRead,
        expirationHours: source.expirationHours,
        rules: keywords.length > 0 ? { create: keywords.map(keyword => ({ keyword })) } : undefined,
      },
      include: { rules: true },
    });
  } catch (err) {
    await removePdf(basePdfPath);
    throw err;
  }
}
