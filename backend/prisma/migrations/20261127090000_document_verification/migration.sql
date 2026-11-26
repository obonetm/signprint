-- A6: Código Seguro de Verificación, huella del PDF firmado y datos del sello
ALTER TABLE "Document" ADD COLUMN "verificationCode" TEXT;
ALTER TABLE "Document" ADD COLUMN "signedPdfSha256" TEXT;
ALTER TABLE "Document" ADD COLUMN "sealJson" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Document_verificationCode_key" ON "Document"("verificationCode");