-- PD-05 · T-05.3b · hash del PDF y agente de origen, para rechazar duplicados de un mismo agente.
-- Reversión: DROP INDEX "Document_tenantId_sourceAgent_contentSha256_idx"; ALTER TABLE "Document" DROP COLUMN "contentSha256", DROP COLUMN "sourceAgent";
ALTER TABLE "Document" ADD COLUMN "contentSha256" TEXT, ADD COLUMN "sourceAgent" TEXT;
CREATE INDEX "Document_tenantId_sourceAgent_contentSha256_idx" ON "Document"("tenantId", "sourceAgent", "contentSha256");
