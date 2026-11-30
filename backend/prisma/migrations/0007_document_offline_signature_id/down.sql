-- Reversión de 0007_document_offline_signature_id (ADR-0016). Prisma no la ejecuta: se aplica a mano como app_migrator
-- y después se borra la fila de 0007 de _prisma_migrations (o se restaura la copia previa).
DROP INDEX "Document_offlineSignatureId_key";
ALTER TABLE "Document" DROP COLUMN "offlineSignatureId";
