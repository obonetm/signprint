-- T-03.7b y T-03.7d (ADR-0017) · TSA configurable desde la pantalla de SuperAdmin y sello de tiempo posterior.

-- Ajustes de toda la instalación (hoy, la TSA). Global por diseño: como SuperAdmin y GlobalTemplate, app_user no
-- tiene ninguna política (no ve ni toca nada) y solo app_superadmin lee y escribe.
CREATE TABLE "InstallationSetting" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "InstallationSetting_pkey" PRIMARY KEY ("key")
);
ALTER TABLE "InstallationSetting" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InstallationSetting" FORCE ROW LEVEL SECURITY;
CREATE POLICY superadmin_all ON "InstallationSetting" TO app_superadmin USING (true) WITH CHECK (true);

-- Documentos sellados sin sello de tiempo, que recibirán uno posterior al configurar la TSA
ALTER TABLE "Document" ADD COLUMN "lateTimestampPending" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Document" ADD COLUMN "lateTimestampAt" TIMESTAMPTZ(3);
CREATE INDEX "Document_tenantId_lateTimestampPending_idx" ON "Document"("tenantId", "lateTimestampPending");

-- Los ya sellados sin sello de tiempo (nivel B-B) entran en la cola del sello posterior
UPDATE "Document" SET "lateTimestampPending" = true
 WHERE "status" = 'COMPLETED' AND "padesLevel" = 'B-B' AND "signedPdfPath" IS NOT NULL;
