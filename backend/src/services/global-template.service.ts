import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import prisma from '../lib/prisma';
import { AppError } from '../errors';
import { logger } from '../lib/logger';
import { runAsSystem } from '../lib/tenant-context';
import type { Prisma } from '@prisma/client';

/**
 * Plantillas globales: SuperAdmin publica como global una copia de la plantilla de un departamento (nombre, campos,
 * patrón de nombre de archivo y PDF base) y el IT de cualquier departamento la importa como copia propia, que luego
 * edita como cualquier otra. Las copias son independientes: retirar la global no toca las importadas.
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
  if (!rel || rel.includes('..')) return;
  await fs.promises.unlink(path.join(UPLOADS_DIR, rel)).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') logger.error({ err }, '[GlobalTemplates] No se pudo borrar un PDF base');
  });
}

const LIST_SELECT = { id: true, name: true, filenamePattern: true, createdAt: true, basePdfPath: true } as const;

/** Lista de plantillas globales (sin los campos ni la ruta del PDF). Llamar con contexto app_superadmin. */
export async function listGlobalTemplates() {
  const rows = await prisma.globalTemplate.findMany({ orderBy: { name: 'asc' }, select: LIST_SELECT });
  return rows.map(({ basePdfPath, ...rest }) => ({ ...rest, hasPdf: !!basePdfPath }));
}

/** La misma lista para el IT de un departamento (lectura global por diseño). */
export function listGlobalTemplatesForTenant() {
  return runAsSystem('listar plantillas globales para importarlas', listGlobalTemplates);
}

/** Plantillas de un departamento, para elegir cuál publicar (contexto app_superadmin). */
export async function listTenantTemplates(tenantId: string) {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
  if (!tenant) throw new AppError('Departamento no encontrado', 404, 'TENANT_NOT_FOUND');
  const rows = await prisma.template.findMany({ where: { tenantId }, orderBy: { name: 'asc' }, select: LIST_SELECT });
  return rows.map(({ basePdfPath, ...rest }) => ({ ...rest, hasPdf: !!basePdfPath }));
}

/** Publica como global una copia de la plantilla `templateId` del departamento `tenantId` (contexto app_superadmin). */
export async function publishTemplate(tenantId: string, templateId: string) {
  const source = await prisma.template.findFirst({ where: { id: templateId, tenantId } });
  if (!source) throw new AppError('Plantilla no encontrada en ese departamento.', 404, 'TEMPLATE_NOT_FOUND');
  const basePdfPath = await copyPdf(source.basePdfPath, GLOBAL_DIR);
  try {
    const created = await prisma.globalTemplate.create({
      data: { name: source.name, schemaJson: source.schemaJson as Prisma.InputJsonValue, basePdfPath, filenamePattern: source.filenamePattern },
      select: LIST_SELECT,
    });
    const { basePdfPath: pdf, ...rest } = created;
    return { ...rest, hasPdf: !!pdf };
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
  try {
    return await prisma.template.create({
      data: { tenantId, name: source.name, schemaJson: source.schemaJson as Prisma.InputJsonValue, basePdfPath, filenamePattern: source.filenamePattern },
      include: { rules: true },
    });
  } catch (err) {
    await removePdf(basePdfPath);
    throw err;
  }
}
