-- B5: revocación del consentimiento
ALTER TABLE "Document" ADD COLUMN "revokesDocumentId" TEXT;
ALTER TABLE "Document" ADD COLUMN "revokedAt" DATETIME;
ALTER TABLE "Document" ADD COLUMN "revokedByDocumentId" TEXT;

CREATE INDEX "Document_revokesDocumentId_idx" ON "Document"("revokesDocumentId");
