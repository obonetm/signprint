-- AlterTable
ALTER TABLE "Document" ADD COLUMN "lockedAt" DATETIME;

-- CreateIndex
CREATE INDEX "Document_status_lockedAt_idx" ON "Document"("status", "lockedAt");
