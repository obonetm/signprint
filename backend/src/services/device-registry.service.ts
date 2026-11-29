import { runAsTenant } from '../lib/tenant-context';
import crypto from 'crypto';
import prisma from '../lib/prisma';
import { AppError } from '../errors';
import { audit } from './audit.service';
import { newTabletId } from './device-token.service';

/**
 * C1 · Inventario de dispositivos del departamento.
 *
 * - Tablets: se registran solas en el login de departamento. La tablet guarda el `tid` que le dio el servidor
 *   y lo presenta en el siguiente login (`deviceId`): así conserva su identidad y su nombre en el inventario.
 * - IT pone nombre, fabricante, modelo y nº de serie, y puede BLOQUEAR (tablet perdida: sus tokens dejan de
 *   valer sin cambiar la contraseña del departamento) o dar de BAJA un equipo.
 * - Pads de firma y puestos (C2–C4) se registran a mano y se emparejan pad ↔ puesto.
 * - La hoja de evidencias identifica la tablet por su nombre y nº de serie, no solo por el `tid`.
 * - Tablets con tokens anteriores a C1 (tid sin registro) siguen funcionando.
 */

export const DEVICE_STATUSES = ['ACTIVE', 'BLOCKED', 'RETIRED'] as const;
const TABLET_ID_RE = /^TABLET-[0-9A-F]{10}$/;
const LAST_SEEN_RESOLUTION_MS = 5 * 60_000;
const CACHE_TTL_MS = 30_000;

const statusCache = new Map<string, { status: string | null; at: number }>();

export const DEVICE_BLOCKED_MESSAGE = 'Esta tablet está bloqueada o dada de baja en el inventario del departamento. Contacte con IT.';

/** Identidad de la tablet para este login: la que presenta (si es suya y está activa) o una nueva. */
export async function registerTabletLogin(tenantId: string, presentedId: unknown, userAgent?: string): Promise<string> {
  const ua = typeof userAgent === 'string' ? userAgent.slice(0, 300) : null;
  if (typeof presentedId === 'string' && TABLET_ID_RE.test(presentedId)) {
    const existing = await prisma.device.findUnique({ where: { id: presentedId } });
    if (existing && existing.tenantId === tenantId) {
      if (existing.status !== 'ACTIVE') throw new AppError(DEVICE_BLOCKED_MESSAGE, 403, 'DEVICE_BLOCKED');
      await prisma.device.update({ where: { id: existing.id }, data: { lastSeenAt: new Date(), userAgent: ua } });
      return existing.id;
    }
    // Un id de otro departamento (o borrado) no se reutiliza: se emite uno nuevo
  }
  const id = newTabletId();
  await prisma.device.create({ data: { id, tenantId, kind: 'TABLET', lastSeenAt: new Date(), userAgent: ua } });
  return id;
}

/** ¿Puede usarse este tid? true si está activo o no está registrado (tokens anteriores a C1). Con caché corta. */
export async function isTabletUsable(tenantId: string, tid: string | undefined): Promise<boolean> {
  if (!tid) return true;
  const key = `${tenantId}:${tid}`;
  const cached = statusCache.get(key);
  let status: string | null;
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    status = cached.status;
  } else {
    const row = await prisma.device.findFirst({ where: { id: tid, tenantId }, select: { status: true, lastSeenAt: true } });
    status = row?.status ?? null;
    statusCache.set(key, { status, at: Date.now() });
    if (row && (!row.lastSeenAt || Date.now() - row.lastSeenAt.getTime() > LAST_SEEN_RESOLUTION_MS)) {
      await prisma.device.update({ where: { id: tid }, data: { lastSeenAt: new Date() } }).catch(() => {});
    }
  }
  return status === null || status === 'ACTIVE';
}

/** Texto de la tablet para la hoja de evidencias: «Nombre (Fabricante Modelo, nº serie X) · TABLET-…». */
async function describeTabletUnscoped(tenantId: string, tid: string): Promise<string> {
  const d = await prisma.device.findFirst({ where: { id: tid, tenantId } }).catch(() => null);
  if (!d) return tid;
  const hw = [d.manufacturer, d.model].filter(Boolean).join(' ');
  const details = [hw, d.serialNumber ? `nº serie ${d.serialNumber}` : ''].filter(Boolean).join(', ');
  if (!d.label && !details) return tid;   // registrada pero sin datos: igual que antes de C1
  const name = d.label || 'Tablet';
  return `${name}${details ? ` (${details})` : ''} · ${tid}`.slice(0, 200);
}

const text = (v: unknown, max: number, field: string): string | null | undefined => {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > max || /[<>]/.test(v)) throw new AppError(`${field}: texto de hasta ${max} caracteres.`, 400, 'INVALID_DEVICE');
  return v.trim();
};

export async function listDevices(tenantId: string) {
  return prisma.device.findMany({ where: { tenantId }, orderBy: [{ status: 'asc' }, { kind: 'asc' }, { lastSeenAt: 'desc' }] });
}

export async function createPeripheral(tenantId: string, operatorId: string, body: Record<string, unknown>) {
  const kind = body.kind;
  if (kind !== 'PAD' && kind !== 'STATION') throw new AppError('Solo se registran a mano pads (PAD) y puestos (STATION); las tablets se registran solas.', 400, 'INVALID_DEVICE');
  const created = await prisma.device.create({
    data: {
      id: `${kind}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`,
      tenantId, kind,
      label: text(body.label, 80, 'Nombre') ?? null,
      manufacturer: text(body.manufacturer, 60, 'Fabricante') ?? null,
      model: text(body.model, 60, 'Modelo') ?? null,
      serialNumber: text(body.serialNumber, 60, 'Nº de serie') ?? null,
      capabilities: text(body.capabilities, 1000, 'Capacidades') ?? null,
    },
  });
  await audit({ tenantId, eventType: 'SETTING_CHANGED', operatorId, description: `Dispositivo registrado: ${created.kind} ${created.id}.` });
  return created;
}

export async function updateDevice(tenantId: string, operatorId: string, id: string, body: Record<string, unknown>) {
  const device = await prisma.device.findFirst({ where: { id, tenantId } });
  if (!device) throw new AppError('Dispositivo no encontrado.', 404, 'DEVICE_NOT_FOUND');
  const status = body.status;
  if (status !== undefined && !(DEVICE_STATUSES as readonly unknown[]).includes(status)) throw new AppError('Estado no válido.', 400, 'INVALID_DEVICE');
  let pairedWithId: string | null | undefined;
  if (body.pairedWithId !== undefined) {
    if (body.pairedWithId === null || body.pairedWithId === '') pairedWithId = null;
    else {
      if (device.kind !== 'PAD') throw new AppError('Solo un pad se empareja con un puesto.', 400, 'INVALID_DEVICE');
      const station = await prisma.device.findFirst({ where: { id: String(body.pairedWithId), tenantId, kind: 'STATION' } });
      if (!station) throw new AppError('El puesto no existe en el departamento.', 400, 'INVALID_DEVICE');
      pairedWithId = station.id;
    }
  }
  const updated = await prisma.device.update({
    where: { id },
    data: {
      label: text(body.label, 80, 'Nombre'),
      manufacturer: text(body.manufacturer, 60, 'Fabricante'),
      model: text(body.model, 60, 'Modelo'),
      serialNumber: text(body.serialNumber, 60, 'Nº de serie'),
      capabilities: text(body.capabilities, 1000, 'Capacidades'),
      ...(pairedWithId !== undefined ? { pairedWithId } : {}),
      ...(status !== undefined ? { status: status as string } : {}),
    },
  });
  for (const key of statusCache.keys()) if (key.endsWith(`:${id}`)) statusCache.delete(key);
  if (status !== undefined && status !== device.status) {
    await audit({ tenantId, eventType: 'SETTING_CHANGED', operatorId, description: `Dispositivo ${id} (${device.label ?? device.kind}): ${device.status} → ${String(status)}.` });
  }
  return updated;
}

/** Con el contexto del departamento que recibe (RLS, ADR-0011), se llame desde donde se llame. */
export const describeTablet: typeof describeTabletUnscoped = (tenantId, ...rest) => runAsTenant(tenantId, () => describeTabletUnscoped(tenantId, ...rest));
