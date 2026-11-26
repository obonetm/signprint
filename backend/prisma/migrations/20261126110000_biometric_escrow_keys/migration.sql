-- CreateTable
CREATE TABLE "BiometricKey" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT NOT NULL,
    "keyId" TEXT NOT NULL,
    "publicPem" TEXT NOT NULL,
    "label" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retiredAt" DATETIME,
    CONSTRAINT "BiometricKey_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "BiometricKey_tenantId_status_idx" ON "BiometricKey"("tenantId", "status");

-- CreateIndex
CREATE INDEX "BiometricKey_tenantId_keyId_idx" ON "BiometricKey"("tenantId", "keyId");
