-- T-03.2b (ADR-0010): sellado pendiente cuando ninguna TSA responde, y T-03.3: versiones anteriores del PDF
-- Reversible: DROP TABLE "PendingSeal"; y quitar la columna previousPdfPaths de "Document".

-- AlterTable
ALTER TABLE "Document" ADD COLUMN "previousPdfPaths" TEXT;

-- CreateTable
CREATE TABLE "PendingSeal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'PENDING',
    "payload" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "alertedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PendingSeal_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "PendingSeal_documentId_key" ON "PendingSeal"("documentId");
CREATE INDEX "PendingSeal_tenantId_idx" ON "PendingSeal"("tenantId");
CREATE INDEX "PendingSeal_state_nextAttemptAt_idx" ON "PendingSeal"("state", "nextAttemptAt");
