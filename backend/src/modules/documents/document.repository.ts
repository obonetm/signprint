import type { Prisma } from '@prisma/client';
import prisma from '../../lib/prisma';
import { AppError } from '../../errors';
import { appendAuditEntry, withAuditTransaction } from '../../services/audit.service';
import { DOCUMENT_STATUS, type DocumentStatus } from '../../constants';
import { newSignNonce } from '../../services/biometric-binding';
import { actorMayEver, DocumentActorKind, DocumentEvent, DocumentTransitionError, resolveTransition, TRANSITION_FORBIDDEN, transition, type DocumentActor } from '../../domain/documentState';

/**
 * Campos que necesitan la bandeja, el histórico y el editor (AUDITORIA SEC-2). Nunca el vector biométrico
 * cifrado, el hash del nonce de firma, el registro de evidencias ni el sello: antes se devolvían en cada listado.
 */
export const DOCUMENT_LIST_SELECT = {
  id: true, tenantId: true, filename: true, originPc: true, status: true, templateId: true,
  deviceGroup: true, createdAt: true, signedAt: true, pdfFilePath: true, signedPdfPath: true,
  lockedByTabletId: true, lockedByOperatorId: true, lockedAt: true, version: true,
  consentDecision: true, revokesDocumentId: true, revokedAt: true,
  // B1: el editor propone con ellos la identidad del paciente
  extractedMetadata: true,
  template: { select: { id: true, name: true, schemaJson: true, requireFullRead: true, expirationHours: true, filenamePattern: true } },
  // Quién lo reservó, firmó o canceló (columna «operador» del histórico; antes no se enviaba y salía «Ninguno").
  // Sin la descripción, que puede llevar nombres
  auditLogs: {
    where: { eventType: { in: ['DOCUMENT_LOCKED', 'DOCUMENT_SIGNED', 'DOCUMENT_CANCELLED'] } },
    select: { id: true, eventType: true, operatorId: true, timestamp: true },
    orderBy: { timestamp: 'asc' },
  },
} satisfies Prisma.DocumentSelect;

export class DocumentRepository {
  /**
   * Una página de documentos del departamento (los más recientes primero). `cursor` es el id del último de la
   * página anterior; `nextCursor` es null si no hay más.
   */
  static async findMany(
    tenantId: string,
    filters: { status?: DocumentStatus; deviceGroup?: string; limit: number; cursor?: string }
  ) {
    const rows = await prisma.document.findMany({
      where: {
        tenantId,
        ...(filters.status ? { status: filters.status } : {}),
        ...(filters.deviceGroup ? { deviceGroup: filters.deviceGroup } : {})
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: DOCUMENT_LIST_SELECT,
      take: filters.limit + 1,
      ...(filters.cursor ? { cursor: { id: filters.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > filters.limit;
    const items = hasMore ? rows.slice(0, filters.limit) : rows;
    return { items, nextCursor: hasMore ? items[items.length - 1].id : null };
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
        throw new AppError('El documento no existe, no pertenece al tenant o ya no está en estado PENDING.', 409);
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
   * Ejecuta la lógica de OCC para reclamar un documento (Lock). Transición CLAIM (PENDING → PROCESSING).
   */
  static async claimDocument(
    id: string,
    tenantId: string,
    tabletId: string,
    actor: DocumentActor
  ) {
    const operatorId = actor.operatorId;
    return withAuditTransaction(tenantId, async (tx) => {
      const document = await tx.document.findUnique({ where: { id } });

      if (!document || document.tenantId !== tenantId) {
        throw new AppError('Documento no encontrado o acceso denegado.', 404);
      }

      if (document.status !== DOCUMENT_STATUS.PENDING) {
        throw new AppError(
            `El documento no está disponible. Estado actual: ${document.status}.` +
            (document.lockedByTabletId ? ` Bloqueado por la tableta: ${document.lockedByTabletId}.` : '')
          , 409);
      }

      // A2: nonce de un solo uso para vincular el vector biométrico a ESTE reclamo (en BD solo su hash)
      const { nonce: signNonce, hash: signNonceHash } = newSignNonce();

      const result = await transition(tx, document, DocumentEvent.CLAIM, actor, {
        data: {
          lockedByTabletId: tabletId,
          lockedByOperatorId: operatorId,
          lockedAt: new Date(),
          signNonceHash,
          version: { increment: 1 }
        },
        description: `Documento bloqueado para firma por la tableta ${tabletId} (Operador: ${operatorId})`
      });

      if (!result) {
        throw new AppError('Conflicto de concurrencia: el documento fue modificado o bloqueado por otro proceso.', 409);
      }

      const updatedDocument = await tx.document.findUniqueOrThrow({
        where: { id },
        include: { template: true }
      });

      return { updatedDocument, auditLog: result.auditLog, signNonce };
    });
  }

  /**
   * Libera el bloqueo de un documento en PROCESSING y lo devuelve a PENDING (transición RELEASE).
   * Solo quien lo reclamó (o un IT) puede liberarlo.
   */
  static async releaseDocument(
    id: string,
    tenantId: string,
    actor: DocumentActor
  ) {
    const isIT = actor.kind === DocumentActorKind.IT;
    return withAuditTransaction(tenantId, async (tx) => {
      const current = await tx.document.findFirst({ where: { id, tenantId } });

      if (!current) {
        throw new AppError('Documento no encontrado o acceso denegado.', 404);
      }
      if (current.status !== DOCUMENT_STATUS.PROCESSING) {
        throw new AppError(`El documento no está bloqueado. Estado actual: ${current.status}.`, 409);
      }
      if (!isIT && current.lockedByOperatorId !== actor.operatorId) {
        throw new AppError('Solo quien reclamó el documento (o un perfil IT) puede liberarlo.', 403);
      }

      const result = await transition(tx, current, DocumentEvent.RELEASE, actor, {
        where: { version: current.version },
        data: {
          lockedByTabletId: null,
          lockedByOperatorId: null,
          lockedAt: null,
          signNonceHash: null,
          version: { increment: 1 }
        },
        description: `Documento liberado (antes bloqueado por la tableta ${current.lockedByTabletId ?? 'desconocida'}, operador ${current.lockedByOperatorId ?? 'desconocido'}).`
      });

      if (!result) {
        throw new AppError('Conflicto de concurrencia: el documento cambió mientras se liberaba.', 409);
      }

      return tx.document.findUniqueOrThrow({ where: { id }, include: { template: true } });
    });
  }

  /**
   * Realiza un borrado lógico (soft-delete) del documento: transición CANCEL (PENDING/PROCESSING → CANCELLED).
   * El actor decide desde qué estados se puede (la integración solo cancela PENDING).
   */
  static async softDelete(
    id: string,
    tenantId: string,
    actor: DocumentActor,
    description = 'Documento cancelado sin ser firmado (borrado por usuario).'
  ) {
    const conflict = () => new AppError('Conflicto de concurrencia: el documento no existe o ya no se puede cancelar.', 409);
    return withAuditTransaction(tenantId, async (tx) => {
      const current = await tx.document.findFirst({ where: { id, tenantId }, select: { id: true, tenantId: true, status: true } });
      if (!current) throw conflict();
      // 403 si este actor no cancela nunca (B4). Si cancela, pero no desde el estado actual, el 409 de siempre: el
      // estado no lo admite, o cambió desde que la ruta lo miró (ADR-0009: la API v1 ve PENDING y una tablet lo
      // reclama antes de escribir → conflicto, no prohibición)
      try {
        resolveTransition(current.status, DocumentEvent.CANCEL, actor.kind);
      } catch (error) {
        const forbidden = error instanceof DocumentTransitionError && error.code === TRANSITION_FORBIDDEN;
        if (forbidden && !actorMayEver(DocumentEvent.CANCEL, actor.kind)) throw error;
        throw conflict();
      }

      const result = await transition(tx, current, DocumentEvent.CANCEL, actor, {
        data: {
          lockedByTabletId: null,
          lockedByOperatorId: null,
          lockedAt: null,
          signNonceHash: null,
          version: { increment: 1 }
        },
        description
      });

      if (!result) throw conflict();

      return tx.document.findUniqueOrThrow({ where: { id } });
    });
  }
}
