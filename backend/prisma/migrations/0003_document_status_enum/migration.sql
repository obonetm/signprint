-- T-00.6: Document.status pasa de TEXT a enum de PostgreSQL.
-- Los valores son los de DOCUMENT_STATUS (backend/src/constants.ts). Si alguna fila tuviera un estado fuera de la
-- lista, el ALTER falla y no cambia nada (DDL transaccional): no se corrige en silencio un estado desconocido.
-- La reversión está en down.sql (Prisma no la ejecuta).
-- RLS: las políticas de "Document" solo miran tenantId, no se tocan. Los índices que incluyen "status" se
-- reconstruyen solos con el cambio de tipo.

CREATE TYPE "DocumentStatus" AS ENUM (
    'PENDING',
    'PROCESSING',
    'COMPLETED',
    'CANCELLED',
    'MARKING_FOR_DELETION',
    'EXPIRED',
    'PENDING_TIMESTAMP',
    'SEAL_ERROR'
);

ALTER TABLE "Document" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "Document" ALTER COLUMN "status" TYPE "DocumentStatus" USING ("status"::"DocumentStatus");
ALTER TABLE "Document" ALTER COLUMN "status" SET DEFAULT 'PENDING';
