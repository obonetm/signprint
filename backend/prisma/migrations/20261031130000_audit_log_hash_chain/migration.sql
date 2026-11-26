-- M10-integridad: cadena de hash por departamento en AuditLog.
-- Los registros anteriores quedan con chainSeq/prevHash/hash a NULL; el arranque del servidor los sella
-- (bootstrap/seal-audit-chain.ts) y añade un evento AUDIT_CHAIN_SEALED como ancla «génesis».

-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN "chainSeq" INTEGER;
ALTER TABLE "AuditLog" ADD COLUMN "hash" TEXT;
ALTER TABLE "AuditLog" ADD COLUMN "prevHash" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "AuditLog_tenantId_chainSeq_key" ON "AuditLog"("tenantId", "chainSeq");
