-- Reversión de 0005_document_content_hash (T-05.3b). Prisma no la ejecuta: se aplica a mano como app_migrator
-- y después se borra la fila de 0005 de _prisma_migrations (o se restaura la copia previa).
DROP INDEX "Document_tenantId_sourceAgent_contentSha256_idx";
ALTER TABLE "Document" DROP COLUMN "contentSha256", DROP COLUMN "sourceAgent";