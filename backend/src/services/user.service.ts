import bcrypt from 'bcryptjs';
import prisma from '../lib/prisma';
import { Prisma } from '@prisma/client';
import { AppError } from '../errors';
import {
  isProfessionalCategory, isReservedOperatorId, isValidPin, PIN_RULE_MESSAGE, PROFESSIONAL_CATEGORIES, RESERVED_OPERATOR_ID_MESSAGE, ROLES,
} from '../constants';

const CATEGORY_MESSAGE = `Categoría inválida. Debe ser una de: ${PROFESSIONAL_CATEGORIES.join(', ')}`;

// Nunca se devuelve el hash del PIN ni los contadores de bloqueo al cliente
const SAFE_USER_SELECT = {
  id: true,
  tenantId: true,
  operatorId: true,
  name: true,
  role: true,
  category: true,
  createdAt: true,
} satisfies Prisma.UserSelect;

export class UserService {
  /**
   * Obtiene la lista de usuarios.
   * @param tenantId Opcional. Si se proporciona, filtra los profesionales por departamento.
   * @param minimal Solo id, operatorId y nombre (pantalla de login con token de dispositivo: sin roles).
   */
  static async getUsers(tenantId?: string, minimal = false) {
    if (minimal) {
      return prisma.user.findMany({
        where: { isActive: true, ...(tenantId ? { tenantId } : {}) },
        select: { id: true, operatorId: true, name: true },
        orderBy: { name: 'asc' },
      });
    }

    return prisma.user.findMany({
      // ADR-0018: los perfiles desactivados (los IT anteriores) no aparecen
      where: { isActive: true, ...(tenantId ? { tenantId } : {}) },
      select: {
        ...SAFE_USER_SELECT,
        ...(tenantId ? {} : { tenant: { select: { name: true } } })
      },
      orderBy: tenantId
        ? [{ category: 'asc' }, { name: 'asc' }]
        : [{ tenantId: 'asc' }, { category: 'asc' }, { name: 'asc' }],
    });
  }

  static async getUserByTenantAndOperator(tenantId: string, operatorId: string) {
    return prisma.user.findUnique({
      where: {
        tenantId_operatorId: { tenantId, operatorId }
      }
    });
  }

  /** Con `scopeTenantId` solo encuentra usuarios de ese departamento (un id ajeno equivale a inexistente). */
  static async getUserById(id: string, scopeTenantId?: string) {
    return prisma.user.findFirst({ where: { id, ...(scopeTenantId ? { tenantId: scopeTenantId } : {}) } });
  }

  /** ADR-0018: todos los profesionales tienen el rol de firma; la categoría es obligatoria. */
  static async createUser(data: { tenantId: string, operatorId: string, name: string, category: unknown, pin?: string }) {
    if (!isProfessionalCategory(data.category)) {
      throw new AppError(CATEGORY_MESSAGE, 400, 'INVALID_CATEGORY');
    }

    // Sin PIN por defecto: un alta sin PIN (o con uno mal formado) se rechaza
    if (!isValidPin(data.pin)) {
      throw new AppError(PIN_RULE_MESSAGE, 400, 'INVALID_PIN');
    }

    // ADR-0009: los operadores del agente, del sistema y del SuperAdmin no se pueden suplantar en la auditoría
    if (typeof data.operatorId === 'string' && isReservedOperatorId(data.operatorId)) {
      throw new AppError(RESERVED_OPERATOR_ID_MESSAGE, 400, 'RESERVED_OPERATOR_ID');
    }

    const existing = await this.getUserByTenantAndOperator(data.tenantId, data.operatorId);
    if (existing) {
      throw new AppError(`Ya existe un profesional con ID '${data.operatorId}' en este departamento`, 409);
    }

    const hashedPin = await bcrypt.hash(data.pin, 10);

    return prisma.user.create({
      data: {
        tenantId: data.tenantId,
        operatorId: data.operatorId,
        name: data.name,
        role: ROLES.PROFESSIONAL,
        category: data.category,
        pin: hashedPin,
        // H-1: el PIN lo eligió IT, no el profesional: debe cambiarlo en su primer acceso
        mustChangeSecret: true,
      },
      select: SAFE_USER_SELECT,
    });
  }

  /**
   * @param scopeTenantId Si se indica, solo actúa sobre un usuario de ese departamento y NO permite
   *   moverlo a otro. Sin él (operaciones globales de administración) se puede cambiar `tenantId`.
   */
  static async updateUser(
    id: string,
    data: { tenantId?: string, name?: string, category?: unknown, pin?: string },
    scopeTenantId?: string
  ) {
    if (data.category !== undefined && data.category !== null && data.category !== '' && !isProfessionalCategory(data.category)) {
      throw new AppError(CATEGORY_MESSAGE, 400, 'INVALID_CATEGORY');
    }
    // PIN ausente o vacío = no se cambia; cualquier otro valor debe cumplir la regla
    if (data.pin !== undefined && data.pin !== null && data.pin !== '' && !isValidPin(data.pin)) {
      throw new AppError(PIN_RULE_MESSAGE, 400, 'INVALID_PIN');
    }

    const updateData: Prisma.UserUncheckedUpdateManyInput = {
      ...(!scopeTenantId && data.tenantId && { tenantId: data.tenantId }),
      ...(data.name && { name: data.name }),
      ...(isProfessionalCategory(data.category) && { category: data.category }),
    };

    if (data.pin) {
      updateData.pin = await bcrypt.hash(data.pin, 10);
      // Restablecer el PIN desbloquea la cuenta
      updateData.failedAttempts = 0;
      updateData.lockedUntil = null;
      // Cambiar el PIN cierra todas las sesiones abiertas con el anterior (M5-b)
      updateData.tokenVersion = { increment: 1 };
      // H-1: un PIN restablecido por IT lo conoce IT: el profesional debe cambiarlo al entrar
      updateData.mustChangeSecret = true;
    }

    const { count } = await prisma.user.updateMany({
      // Un perfil desactivado (IT anterior al ADR-0018) no se edita: no se puede reactivar por aquí
      where: { id, isActive: true, ...(scopeTenantId ? { tenantId: scopeTenantId } : {}) },
      data: updateData,
    });
    if (count === 0) {
      throw new AppError('Profesional no encontrado', 404);
    }

    return prisma.user.findFirstOrThrow({ where: { id }, select: SAFE_USER_SELECT });
  }

  /** Cierra en el servidor todas las sesiones del profesional (los JWT con otra `tv` dejan de valer). */
  static async revokeSessions(id: string, tenantId: string) {
    await prisma.user.updateMany({ where: { id, tenantId }, data: { tokenVersion: { increment: 1 } } });
  }

  /**
   * Cambio del PIN por el propio profesional (H-1): quita `mustChangeSecret`, desbloquea la cuenta y cierra
   * todas las sesiones anteriores. Devuelve el usuario actualizado para emitir un token nuevo.
   */
  static async changeOwnPin(id: string, tenantId: string, newPin: string) {
    if (!isValidPin(newPin)) {
      throw new AppError(PIN_RULE_MESSAGE, 400, 'INVALID_PIN');
    }
    const { count } = await prisma.user.updateMany({
      where: { id, tenantId },
      data: {
        pin: await bcrypt.hash(newPin, 10),
        mustChangeSecret: false,
        failedAttempts: 0,
        lockedUntil: null,
        tokenVersion: { increment: 1 },
      },
    });
    if (count === 0) {
      throw new AppError('Profesional no encontrado', 404);
    }
    return prisma.user.findFirstOrThrow({ where: { id, tenantId } });
  }

  static async deleteUser(id: string, scopeTenantId?: string) {
    const userToDelete = await this.getUserById(id, scopeTenantId);
    if (!userToDelete) {
      throw new AppError('Profesional no encontrado', 404);
    }

    await prisma.user.deleteMany({ where: { id, ...(scopeTenantId ? { tenantId: scopeTenantId } : {}) } });
  }

  static async verifyPin(hashedPin: string, rawPin: string): Promise<boolean> {
    return bcrypt.compare(rawPin, hashedPin);
  }
}
