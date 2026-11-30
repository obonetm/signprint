import { Request, Response } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';

import prisma from '../lib/prisma';
import { sendError } from '../errors';
import { audit, verifyAuditChain } from '../services/audit.service';
import { logger } from '../lib/logger';

/**
 * Consulta del registro de auditoría (M10-lectura). Solo IT, siempre acotado al departamento de la petición
 * (req.tenantId, comprobado contra el token en checkRole). Devuelve únicamente las columnas del propio log:
 * sin unir documentos (el nombre del PDF puede llevar datos del paciente) ni usuarios.
 */

export const AUDIT_PAGE_SIZE_MAX = 100;
export const AUDIT_EXPORT_MAX = 10_000;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const dateParam = z.string().trim().max(40)
  .refine(v => DATE_ONLY.test(v) || !Number.isNaN(Date.parse(v)), 'Fecha no válida (use AAAA-MM-DD o ISO 8601).');

const filtersSchema = z.object({
  from: dateParam.optional(),
  to: dateParam.optional(),
  eventType: z.string().trim().regex(/^[A-Z_]{1,64}$/, 'Tipo de evento no válido.').optional(),
  operatorId: z.string().trim().min(1).max(200).optional(),
  documentId: z.string().trim().min(1).max(64).optional(),
});

const listSchema = filtersSchema.extend({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(AUDIT_PAGE_SIZE_MAX).default(50),
});

type Filters = z.infer<typeof filtersSchema>;

// Las cadenas vacías del formulario equivalen a "sin filtro"
const clean = (query: Request['query']) =>
  Object.fromEntries(Object.entries(query).filter(([, v]) => typeof v === 'string' && v.trim() !== ''));

function buildWhere(tenantId: string, f: Filters): Prisma.AuditLogWhereInput {
  const timestamp: Prisma.DateTimeFilter = {};
  if (f.from) timestamp.gte = new Date(f.from);
  if (f.to) {
    if (DATE_ONLY.test(f.to)) {
      // "hasta 2026-10-31" incluye todo ese día
      const end = new Date(f.to);
      end.setUTCDate(end.getUTCDate() + 1);
      timestamp.lt = end;
    } else {
      timestamp.lte = new Date(f.to);
    }
  }
  return {
    tenantId,
    ...(f.from || f.to ? { timestamp } : {}),
    ...(f.eventType ? { eventType: f.eventType } : {}),
    ...(f.operatorId ? { operatorId: f.operatorId } : {}),
    ...(f.documentId ? { documentId: f.documentId } : {}),
  };
}

const PUBLIC_FIELDS = {
  id: true, timestamp: true, eventType: true, operatorId: true, documentId: true, description: true,
  chainSeq: true, hash: true,
} satisfies Prisma.AuditLogSelect;

const ORDER: Prisma.AuditLogOrderByWithRelationInput[] = [{ timestamp: 'desc' }, { chainSeq: 'desc' }];

// GET /api/audit?from&to&eventType&operatorId&documentId&page&pageSize
export const listAuditLogs = async (req: Request, res: Response): Promise<void> => {
  try {
    const q = listSchema.parse(clean(req.query));
    const where = buildWhere(req.tenantId, q);
    const [total, items] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({ where, select: PUBLIC_FIELDS, orderBy: ORDER, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    ]);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ items, total, page: q.page, pageSize: q.pageSize });
  } catch (error: unknown) {
    sendError(res, error, 'Error al consultar la auditoría');
  }
};

// GET /api/audit/event-types → tipos presentes en el departamento (para el filtro)
export const listAuditEventTypes = async (req: Request, res: Response): Promise<void> => {
  try {
    const rows = await prisma.auditLog.groupBy({ by: ['eventType'], where: { tenantId: req.tenantId }, orderBy: { eventType: 'asc' } });
    res.setHeader('Cache-Control', 'no-store');
    res.json(rows.map(r => r.eventType));
  } catch (error: unknown) {
    sendError(res, error, 'Error al consultar la auditoría');
  }
};

// GET /api/audit/verify → resultado de la cadena de hash del departamento
export const verifyAudit = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await verifyAuditChain(req.tenantId);
    if (!result.ok) {
      logger.warn({ firstBroken: result.firstBroken }, `[Audit] Cadena de auditoría ROTA en el departamento ${req.tenantId}`);
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ...result, verifiedAt: new Date().toISOString() });
  } catch (error: unknown) {
    sendError(res, error, 'Error al verificar la auditoría');
  }
};

// Evita la inyección de fórmulas al abrir el CSV en una hoja de cálculo
const csvCell = (value: unknown): string => {
  let text = value === null || value === undefined ? '' : value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

// GET /api/audit/export.csv?from&to&eventType&operatorId&documentId → como la lista, hasta AUDIT_EXPORT_MAX filas
export const exportAuditCsv = async (req: Request, res: Response): Promise<void> => {
  try {
    const f = filtersSchema.parse(clean(req.query));
    const where = buildWhere(req.tenantId, f);
    const [total, rows] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({ where, select: PUBLIC_FIELDS, orderBy: ORDER, take: AUDIT_EXPORT_MAX }),
    ]);

    const columns = ['timestamp', 'eventType', 'operatorId', 'documentId', 'description', 'chainSeq', 'hash', 'id'] as const;
    const lines = [columns.join(','), ...rows.map(r => columns.map(c => csvCell(r[c])).join(','))];

    // Exportar el registro es en sí una acción auditable (no lleva los filtros: pueden contener identificadores)
    await audit({
      tenantId: req.tenantId,
      eventType: 'AUDIT_EXPORTED',
      operatorId: req.operatorId!,
      description: `Exportación CSV del registro de auditoría: ${rows.length} de ${total} registros.`,
    });

    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="auditoria-${stamp}.csv"`);
    res.setHeader('X-Total-Count', String(total));
    res.setHeader('X-Truncated', String(total > rows.length));
    res.send(`\uFEFF${lines.join('\r\n')}\r\n`);
  } catch (error: unknown) {
    sendError(res, error, 'Error al exportar la auditoría');
  }
};

/** Formato de la exportación verificable (ADR-0020, T-08.4); lo lee tools/audit-verify. Esquema en docs/contracts/. */
export const AUDIT_EXPORT_FORMAT = 'clinicsign-audit-export';
export const AUDIT_EXPORT_VERSION = 1;

/**
 * GET /api/audit/export.json · ADR-0020 (T-08.4): la cadena completa del departamento (con prevHash) y sus anclas
 * (con los tokens de sello de tiempo), para comprobarla fuera del servidor con tools/audit-verify. Un solo JSON en vez
 * del ZIP del ADR: no hace falta ninguna dependencia nueva y la integridad la dan la cadena y las anclas selladas.
 */
export const exportAuditBundle = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = req.tenantId!;
    const [tenant, events, anchors] = await Promise.all([
      prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true, slug: true } }),
      prisma.auditLog.findMany({
        where: { tenantId, chainSeq: { not: null } },
        orderBy: { chainSeq: 'asc' },
        select: { id: true, tenantId: true, chainSeq: true, eventType: true, operatorId: true, documentId: true, timestamp: true, description: true, prevHash: true, hash: true },
      }),
      prisma.auditAnchor.findMany({
        where: { tenantId },
        orderBy: { toSeq: 'asc' },
        select: { tenantId: true, fromSeq: true, toSeq: true, eventCount: true, merkleRoot: true, prevAnchorHash: true, anchorHash: true, createdAt: true, timestampStatus: true, timestampToken: true, timestampedAt: true },
      }),
    ]);

    await audit({
      tenantId,
      eventType: 'AUDIT_EXPORTED',
      operatorId: req.operatorId!,
      description: `Exportación verificable de la auditoría: ${events.length} eventos y ${anchors.length} anclas.`,
    });

    const exportedAt = new Date().toISOString();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', `attachment; filename="auditoria-${tenant?.slug ?? tenantId}-${exportedAt.slice(0, 10)}.json"`);
    res.json({
      manifest: {
        format: AUDIT_EXPORT_FORMAT,
        version: AUDIT_EXPORT_VERSION,
        tenantId,
        tenantName: tenant?.name ?? null,
        exportedAt,
        eventCount: events.length,
        firstSeq: events[0]?.chainSeq ?? null,
        lastSeq: events[events.length - 1]?.chainSeq ?? null,
        anchorCount: anchors.length,
        lastAnchorHash: anchors[anchors.length - 1]?.anchorHash ?? null,
      },
      events: events.map(e => ({ ...e, timestamp: e.timestamp.toISOString() })),
      anchors: anchors.map(a => ({ ...a, createdAt: a.createdAt.toISOString(), timestampedAt: a.timestampedAt?.toISOString() ?? null })),
    });
  } catch (error: unknown) {
    sendError(res, error, 'Error al exportar la auditoría');
  }
};
