-- AlterTable
ALTER TABLE "Document" ADD COLUMN "archiveExpiresAt" DATETIME;
ALTER TABLE "Document" ADD COLUMN "padesLevel" TEXT;
ALTER TABLE "Document" ADD COLUMN "previousPdfSha256s" TEXT;

