-- CreateTable
CREATE TABLE "SignatureSlot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "role" TEXT NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL,
    "fieldNumbers" TEXT NOT NULL,
    "signerName" TEXT,
    "signerIdType" TEXT,
    "signerIdNumber" TEXT,
    "identificationMethod" TEXT,
    "relation" TEXT,
    "operatorId" TEXT,
    "tabletId" TEXT,
    "evidenceLevel" TEXT,
    "signedAt" DATETIME,
    CONSTRAINT "SignatureSlot_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "SignatureSlot_documentId_order_key" ON "SignatureSlot"("documentId", "order");

-- CreateIndex
CREATE INDEX "SignatureSlot_tenantId_idx" ON "SignatureSlot"("tenantId");
