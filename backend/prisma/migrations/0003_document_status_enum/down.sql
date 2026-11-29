-- Reversión de 0003_document_status_enum (T-00.6). Prisma no la ejecuta: se aplica a mano como app_migrator
-- y después se borra la fila de 0003 de _prisma_migrations (o se restaura la copia previa).
ALTER TABLE "Document" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "Document" ALTER COLUMN "status" TYPE TEXT USING ("status"::TEXT);
ALTER TABLE "Document" ALTER COLUMN "status" SET DEFAULT 'PENDING';
DROP TYPE "DocumentStatus";
