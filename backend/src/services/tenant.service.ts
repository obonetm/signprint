import bcrypt from 'bcryptjs';
import type { Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import { DEFAULT_TENANT_SLUG, TENANT_PASSWORD_MIN_LENGTH } from '../constants';
import { AppError } from '../errors';
import { signDeviceToken } from './device-token.service';
import { registerTabletLogin } from './device-registry.service';
import { audit, auditGlobal } from './audit.service';
import { certificatePath } from './certificate-expiry.service';
import { ensurePrivateDir } from '../utils/secure-fs';
import { logger } from '../lib/logger';
import fs from 'fs';
import path from 'path';

type TenantRow = { id: string; name: string; slug: string; logoUrl: string | null; password: string; mustChangeSecret: boolean };

/** Campos del departamento que se devuelven a la administración: nunca el hash de la contraseña (SEC-1). */
export const TENANT_PUBLIC_SELECT = {
  id: true,
  name: true,
  slug: true,
  logoUrl: true,
  plan: true,
  isActive: true,
  createdAt: true,
  mustChangeSecret: true,
} satisfies Prisma.TenantSelect;

// ── Validación de los datos de un departamento (CFG-5): mismas reglas en el alta y en la edición ──
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;

function tenantName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (name.length < 1 || name.length > 120) throw new AppError('El nombre del departamento es obligatorio (máximo 120 caracteres).', 400, 'VALIDATION_ERROR');
  return name;
}

function tenantSlug(value: unknown): string {
  const slug = typeof value === 'string' ? value.trim() : '';
  if (!SLUG_RE.test(slug)) {
    throw new AppError('El código del departamento debe tener de 2 a 64 caracteres: letras, números, punto, guion o guion bajo.', 400, 'VALIDATION_ERROR');
  }
  return slug;
}

function tenantPassword(value: unknown): string {
  if (typeof value !== 'string' || value.length < TENANT_PASSWORD_MIN_LENGTH) {
    throw new AppError(`La contraseña del departamento debe tener al menos ${TENANT_PASSWORD_MIN_LENGTH} caracteres.`, 400, 'WEAK_SECRET');
  }
  return value;
}

/** Respuesta del login de departamento: token de dispositivo con la identidad de la tablet (H-2). */
export interface TabletContext { deviceId?: unknown; userAgent?: string }

async function loginPayload(tenant: TenantRow, ctx: TabletContext = {}) {
  const base = { id: tenant.id, name: tenant.name, slug: tenant.slug, logoUrl: tenant.logoUrl };
  // H-1: con la contraseña inicial pendiente de cambio no se emite token: la tablet debe cambiarla primero
  if (tenant.mustChangeSecret) return { ...base, mustChangeSecret: true };
  // C1: la tablet conserva su identidad (inventario) si presenta la suya y sigue activa
  const tabletId = await registerTabletLogin(tenant.id, ctx.deviceId, ctx.userAgent);
  return { ...base, mustChangeSecret: false, tabletId, deviceToken: signDeviceToken(tenant, tabletId) };
}

export class TenantService {
  static async login(slug: string, passwordStr: string, ctx: TabletContext = {}) {
    const tenant = await prisma.tenant.findUnique({ where: { slug } });
    if (!tenant) return null;
    
    if (!tenant.isActive) {
      throw Object.assign(new Error('Este departamento está temporalmente desactivado. Contacte con soporte.'), { statusCode: 403 });
    }

    const isMatch = await bcrypt.compare(passwordStr, tenant.password);
    if (!isMatch) return null;

    return loginPayload(tenant, ctx);
  }

  /**
   * Cambio de la contraseña del departamento desde la tablet (obligatorio con mustChangeSecret, H-1).
   * Devuelve null si la contraseña actual no es correcta. Al cambiarla, los tokens de dispositivo
   * anteriores dejan de valer (llevan la huella de la contraseña).
   */
  static async changePassword(slug: string, currentPassword: string, newPassword: string, ctx: TabletContext = {}) {
    const tenant = await prisma.tenant.findUnique({ where: { slug } });
    if (!tenant) return null;
    if (!tenant.isActive) {
      throw new AppError('Este departamento está temporalmente desactivado. Contacte con soporte.', 403);
    }
    if (!(await bcrypt.compare(currentPassword, tenant.password))) return null;

    if (newPassword.length < TENANT_PASSWORD_MIN_LENGTH) {
      throw new AppError(`La contraseña nueva debe tener al menos ${TENANT_PASSWORD_MIN_LENGTH} caracteres.`, 400, 'WEAK_SECRET');
    }
    if (newPassword === currentPassword) {
      throw new AppError('La contraseña nueva debe ser distinta de la actual.', 400, 'SAME_SECRET');
    }

    const updated = await prisma.tenant.update({
      where: { id: tenant.id },
      data: { password: await bcrypt.hash(newPassword, 10), mustChangeSecret: false },
    });
    await audit({ tenantId: tenant.id, eventType: 'SECRET_CHANGED', operatorId: 'DEPARTAMENTO', description: 'Contraseña del departamento cambiada desde una tablet.' });
    return loginPayload(updated, ctx);
  }

  static async getDefaultTenant() {
    return prisma.tenant.findUnique({ where: { slug: DEFAULT_TENANT_SLUG } });
  }

  static async getPublicTenants() {
    return prisma.tenant.findMany({
      where: { isActive: true },
      select: {
        id: true,
        name: true,
        slug: true,
        logoUrl: true
      },
      orderBy: { name: 'asc' }
    });
  }

  static async getGlobalSettings() {
    const defaultTenant = await this.getDefaultTenant();
    if (!defaultTenant) return {};

    const settings = await prisma.setting.findMany({
      where: { 
        tenantId: defaultTenant.id,
        key: { in: ['global_center_name', 'global_logo_url'] }
      }
    });

    return settings.reduce((acc, s) => {
      acc[s.key] = s.value;
      return acc;
    }, {} as Record<string, string>);
  }

  static async getTenants() {
    return prisma.tenant.findMany({
      select: {
        id: true,
        name: true,
        slug: true,
        isActive: true,
        logoUrl: true,
        createdAt: true,
        _count: { select: { users: true, documents: true } }
      },
      orderBy: { createdAt: 'desc' }
    });
  }

  /**
   * Alta de un departamento. La usan IT global (/api/tenants) y SuperAdmin (/api/superadmin/tenants): mismas
   * reglas para los dos (AUDITORIA DUP-2; antes SuperAdmin no validaba nada ni auditaba).
   */
  static async createTenant(data: { name: unknown; slug: unknown; passwordStr: unknown; plan?: string }, operatorId: string) {
    const name = tenantName(data.name);
    const slug = tenantSlug(data.slug);
    const passwordStr = tenantPassword(data.passwordStr);
    const exists = await prisma.tenant.findUnique({ where: { slug } });
    if (exists) {
      throw new AppError('Ya existe un departamento con ese código', 409, 'TENANT_SLUG_TAKEN');
    }

    const tenant = await prisma.tenant.create({
      data: {
        name,
        slug,
        password: await bcrypt.hash(passwordStr, 10),
        isActive: true,
        ...(data.plan ? { plan: data.plan } : {}),
        // H-1: la contraseña la fijó un administrador: la primera tablet debe cambiarla
        mustChangeSecret: true,
      },
      select: TENANT_PUBLIC_SELECT,
    });
    await auditGlobal({ eventType: 'TENANT_CHANGED', operatorId, description: `Departamento creado: ${tenant.name} (${tenant.slug}, id ${tenant.id}).` });
    return tenant;
  }

  /** Cambio de nombre, código, contraseña o estado. El departamento por defecto no cambia de código ni se desactiva. */
  static async updateTenant(id: string, data: { name?: unknown; slug?: unknown; passwordStr?: unknown; isActive?: unknown }, operatorId: string) {
    const tenant = await prisma.tenant.findUnique({ where: { id } });
    if (!tenant) {
      throw new AppError('Departamento no encontrado', 404, 'TENANT_NOT_FOUND');
    }

    const dataToUpdate: Prisma.TenantUpdateInput = {};
    const changes: string[] = [];
    if (data.name !== undefined && data.name !== '') {
      dataToUpdate.name = tenantName(data.name);
      changes.push('nombre');
    }

    if (data.slug !== undefined && data.slug !== '') {
      const slug = tenantSlug(data.slug);
      if (tenant.slug === DEFAULT_TENANT_SLUG && slug !== DEFAULT_TENANT_SLUG) {
        throw new AppError('No se puede cambiar el código del departamento por defecto', 400, 'DEFAULT_TENANT_PROTECTED');
      }
      if (slug !== tenant.slug) {
        const exists = await prisma.tenant.findUnique({ where: { slug } });
        if (exists) {
          throw new AppError('El código introducido ya está en uso por otro departamento', 409, 'TENANT_SLUG_TAKEN');
        }
        changes.push('código');
      }
      dataToUpdate.slug = slug;
    }

    if (data.isActive !== undefined) {
      if (typeof data.isActive !== 'boolean') throw new AppError('isActive debe ser true o false.', 400, 'VALIDATION_ERROR');
      if (tenant.slug === DEFAULT_TENANT_SLUG && !data.isActive) {
        throw new AppError('No se puede desactivar el departamento por defecto', 400, 'DEFAULT_TENANT_PROTECTED');
      }
      if (data.isActive !== tenant.isActive) changes.push(data.isActive ? 'activado' : 'desactivado');
      dataToUpdate.isActive = data.isActive;
    }

    if (data.passwordStr !== undefined && data.passwordStr !== '') {
      dataToUpdate.password = await bcrypt.hash(tenantPassword(data.passwordStr), 10);
      dataToUpdate.mustChangeSecret = true; // H-1: restablecida por un administrador
      changes.push('contraseña restablecida');
    }

    const updated = await prisma.tenant.update({
      where: { id },
      data: dataToUpdate,
      select: TENANT_PUBLIC_SELECT,
    });
    if (changes.length) {
      await auditGlobal({ eventType: 'TENANT_CHANGED', operatorId, description: `Departamento ${updated.slug} (id ${id}) modificado: ${changes.join(', ')}.` });
    }
    return updated;
  }

  /**
   * Baja de un departamento. Antes de borrar se cuentan sus documentos y se guarda la huella final de su cadena
   * de auditoría; después del borrado (que es todo o nada), sus archivos (PDF, plantillas y certificado) se
   * mueven a `uploads/_deleted/<id>-<fecha>/` en lugar de quedar huérfanos o borrarse: pueden estar sujetos a
   * plazos legales de conservación. La baja queda en la auditoría global (AUDITORIA ROB-4).
   */
  static async deleteTenant(id: string, opts: { requestorTenantId?: string; operatorId: string }) {
    const { requestorTenantId, operatorId } = opts;
    const tenant = await prisma.tenant.findUnique({ where: { id } });
    if (!tenant) {
      throw Object.assign(new Error('Departamento no encontrado'), { statusCode: 404 });
    }

    if (tenant.slug === DEFAULT_TENANT_SLUG) {
      throw Object.assign(new Error('No se puede eliminar el departamento por defecto'), { statusCode: 400 });
    }

    if (id === requestorTenantId) {
      throw Object.assign(new Error('No se puede eliminar el departamento actualmente en uso'), { statusCode: 400 });
    }

    const [documents, auditEntries, chainTip] = await Promise.all([
      prisma.document.count({ where: { tenantId: id } }),
      prisma.auditLog.count({ where: { tenantId: id } }),
      prisma.auditLog.findFirst({ where: { tenantId: id, hash: { not: null } }, orderBy: { chainSeq: 'desc' }, select: { chainSeq: true, hash: true } }),
    ]);

    await prisma.$transaction(async (tx) => {
      await tx.auditLog.deleteMany({ where: { tenantId: id } });
      await tx.setting.deleteMany({ where: { tenantId: id } });
      await tx.deviceMapping.deleteMany({ where: { tenantId: id } });
      await tx.document.deleteMany({ where: { tenantId: id } });
      await tx.template.deleteMany({ where: { tenantId: id } });
      await tx.user.deleteMany({ where: { tenantId: id } });
      // D1/D2/C1: claves de API, webhooks (con sus entregas, en cascada) e inventario de dispositivos
      await tx.apiKey.deleteMany({ where: { tenantId: id } });
      await tx.webhook.deleteMany({ where: { tenantId: id } });
      await tx.device.deleteMany({ where: { tenantId: id } });
      await tx.tenant.delete({ where: { id } });
    });

    const quarantine = await quarantineTenantFiles(id);
    await auditGlobal({
      eventType: 'TENANT_DELETED',
      operatorId,
      description: [
        `Departamento eliminado: ${tenant.name} (${tenant.slug}, id ${id}).`,
        `Se borraron ${documents} documento(s) y ${auditEntries} entrada(s) de su auditoría`,
        chainTip ? `(última huella de la cadena: nº ${chainTip.chainSeq}, ${chainTip.hash}).` : '(sin cadena sellada).',
        quarantine.movedTo ? `Archivos movidos a ${quarantine.movedTo}.` : 'No tenía archivos en disco.',
        ...(quarantine.errors.length ? [`No se pudieron mover: ${quarantine.errors.join(', ')} (ver el log del servidor).`] : []),
      ].join(' '),
    });
  }
}

/** Mueve los archivos del departamento a uploads/_deleted/<id>-<fecha>/ (mismo volumen: renombrado, sin copiar). */
async function quarantineTenantFiles(tenantId: string): Promise<{ movedTo: string | null; errors: string[] }> {
  const uploads = path.join(process.cwd(), 'uploads');
  const relTarget = path.join('_deleted', `${tenantId}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  const target = path.join(uploads, relTarget);
  const sources: Array<[from: string, to: string]> = [
    [path.join(uploads, tenantId), path.join(target, 'files')],
    [certificatePath(tenantId), path.join(target, 'certificado.p12')],
  ];
  let moved = false;
  const errors: string[] = [];
  for (const [from, to] of sources) {
    try {
      await fs.promises.access(from);
    } catch {
      continue; // no existe: nada que mover
    }
    try {
      await ensurePrivateDir(target);
      await fs.promises.rename(from, to);
      moved = true;
    } catch (err) {
      logger.error({ err, tenantId, from }, '[TenantService] No se pudo mover a cuarentena un archivo del departamento eliminado');
      errors.push(path.relative(uploads, from));
    }
  }
  return { movedTo: moved ? path.join('uploads', relTarget) : null, errors };
}
