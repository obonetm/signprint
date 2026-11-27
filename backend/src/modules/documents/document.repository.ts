import prisma from '../../lib/prisma';
import { AppError } from '../../errors';
import { appendAuditEntry, withAuditTransaction } from '../../services/audit.service';
import { DOCUMENT_STATUS } from '../../constants';
import { newSignNonce } from '../../services/biometric-binding';

export class DocumentRepository {
  /**
   * Obtiene la lista de documentos para un tenant, con filtros opcionales.
   */
  static async findMany(
    tenantId: string,
    filters?: { status?: string; deviceGroup?: string }
  ) {
    return prisma.document.findMany({
      where: {
        tenantId,
        ...(filters?.status ? { status: filters.status } : {}),
        ...(filters?.deviceGroup ? { deviceGroup: filters.deviceGroup } : {})
      },
      orderBy: { createdAt: 'desc' },
      include: {
        template: true
      }
    });
  }

  /**
   * Obtiene un documento específico asegurando que pertenece al tenant.
   */
  static async findById(id: string, tenantId?: string) {
    return prisma.document.findFirst({
      where: { 
        id, 
        ...(tenantId ? { tenantId } : {}) 
      },
      include: { template: true }
    });
  }

  /**
   * Asigna una plantilla a un documento y crea un log de auditoría en una transacción.
   */
  static async assignTemplate(
    id: string,
    tenantId: string,
    templateId: string,
    operatorId: string
  ) {
    return withAuditTransaction(tenantId, async (tx) => {
      // La plantilla debe existir y ser del mismo departamento: nunca se enlaza (ni se devuelve
      // incluida) una plantilla ajena, y no se llega a un error de clave foránea.
      const template = await tx.template.findFirst({ where: { id: templateId, tenantId }, select: { id: true } });
      if (!template) {
        throw new AppError('Plantilla no encontrada.', 404);
      }

      const countResult = await tx.document.updateMany({
        where: { id, tenantId, status: DOCUMENT_STATUS.PENDING },
        data: { templateId, version: { increment: 1 } }
      });

      if (countResult.count === 0) {
        throw Object.assign(new Error('El documento no existe, no pertenece al tenant o ya no está en estado PENDING.'), { statusCode: 409 });
      }

      const document = await tx.document.findUniqueOrThrow({
        where: { id },
        include: { template: true }
      });

      await appendAuditEntry(tx, {
        tenantId,
        documentId: id,
        eventType: 'TEMPLATE_ASSIGNED',
        operatorId,
        description: `Plantilla asignada manualmente: ${document.template?.name || templateId}`
      });

      return document;
    });
  }

  /**
   * Ejecuta la lógica de OCC para reclamar un documento (Lock).
   */
  static async claimDocument(
    id: string,
    tenantId: string,
    tabletId: string,
    operatorId: string
  ) {
    return withAuditTransaction(tenantId, async (tx) => {
      const document = await tx.document.findUnique({ where: { id } });

      if (!document || document.tenantId !== tenantId) {
        throw Object.assign(new Error('Documento no encontrado o acceso denegado.'), { statusCode: 404 });
      }

      if (document.status !== DOCUMENT_STATUS.PENDING) {
        throw Object.assign(
          new Error(
            `El documento no está disponible. Estado actual: ${document.status}.` +
            (document.lockedByTabletId ? ` Bloqueado por la tableta: ${document.lockedByTabletId}.` : '')
          ),
          { statusCode: 409 }
        );
      }

      // A2: nonce de un solo uso para vincular el vector biométrico a ESTE reclamo (en BD solo su hash)
      const { nonce: signNonce, hash: signNonceHash } = newSignNonce();

      const countResult = await tx.document.updateMany({
        where: { id, status: DOCUMENT_STATUS.PENDING },
        data: {
          status: DOCUMENT_STATUS.PROCESSING,
          lockedByTabletId: tabletId,
          lockedByOperatorId: operatorId,
          lockedAt: new Date(),
          signNonceHash,
          version: { increment: 1 }
        }
      });

      if (countResult.count === 0) {
        throw Object.assign(
          new Error('Conflicto de concurrencia: el documento fue modificado o bloqueado por otro proceso.'),
          { statusCode: 409 }
        );
      }

      const updatedDocument = await tx.document.findUniqueOrThrow({
        where: { id },
        include: { template: true }
      });

      const auditLog = await appendAuditEntry(tx, {
        tenantId,
        documentId: id,
        eventType: 'DOCUMENT_LOCKED',
        operatorId,
        description: `Documento bloqueado para firma por la tableta ${tabletId} (Operador: ${operatorId})`
      });

      return { updatedDocument, auditLog, signNonce };
    });
  }

  /**
   * Libera el bloqueo de un documento en PROCESSING y lo devuelve a PENDING.
   * Solo quien lo reclamó (o un IT) puede liberarlo.
   */
  static async releaseDocument(
    id: string,
    tenantId: string,
    operatorId: string,
    isIT: boolean
  ) {
    return withAuditTransaction(tenantId, async (tx) => {
      const current = await tx.document.findFirst({ where: { id, tenantId } });

      if (!current) {
        throw Object.assign(new Error('Documento no encontrado o acceso denegado.'), { statusCode: 404 });
      }
      if (current.status !== DOCUMENT_STATUS.PROCESSING) {
        throw Object.assign(new Error(`El documento no está bloqueado. Estado actual: ${current.status}.`), { statusCode: 409 });
      }
      if (!isIT && current.lockedByOperatorId !== operatorId) {
        throw Object.assign(new Error('Solo quien reclamó el documento (o un perfil IT) puede liberarlo.'), { statusCode: 403 });
      }

      const { count } = await tx.document.updateMany({
        where: { id, tenantId, status: DOCUMENT_STATUS.PROCESSING, version: current.version },
        data: {
          status: DOCUMENT_STATUS.PENDING,
          lockedByTabletId: null,
          lockedByOperatorId: null,
          lockedAt: null,
          signNonceHash: null,
          version: { increment: 1 }
        }
      });

      if (count === 0) {
        throw Object.assign(new Error('Conflicto de concurrencia: el documento cambió mientras se liberaba.'), { statusCode: 409 });
      }

      const document = await tx.document.findUniqueOrThrow({ where: { id }, include: { template: true } });

      await appendAuditEntry(tx, {
        tenantId,
        documentId: id,
        eventType: 'DOCUMENT_UNLOCKED',
        operatorId,
        description: `Documento liberado (antes bloqueado por la tableta ${current.lockedByTabletId ?? 'desconocida'}, operador ${current.lockedByOperatorId ?? 'desconocido'}).`
      });

      return document;
    });
  }

  /**
   * Realiza un borrado lógico (soft-delete) del documento.
   */
  static async softDelete(
    id: string,
    tenantId: string,
    operatorId: string,
    description = 'Documento cancelado sin ser firmado (borrado por usuario).'
  ) {
    return withAuditTransaction(tenantId, async (tx) => {
      const countResult = await tx.document.updateMany({
        where: { id, tenantId, status: { in: [DOCUMENT_STATUS.PENDING, DOCUMENT_STATUS.PROCESSING] } },
        data: { 
          status: DOCUMENT_STATUS.CANCELLED,
          lockedByTabletId: null,
          lockedByOperatorId: null,
          lockedAt: null,
          signNonceHash: null,
          version: { increment: 1 }
        }
      });

      if (countResult.count === 0) {
        throw Object.assign(
          new Error('Conflicto de concurrencia: el documento no existe o ya no se puede cancelar.'),
          { statusCode: 409 }
        );
      }

      const document = await tx.document.findUniqueOrThrow({ where: { id } });

      await appendAuditEntry(tx, {
        tenantId,
        documentId: id,
        eventType: 'DOCUMENT_CANCELLED',
        operatorId,
        description
      });

      return document;
    });
  }
}
