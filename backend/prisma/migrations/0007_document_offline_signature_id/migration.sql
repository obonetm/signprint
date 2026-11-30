-- PD-07 · T-07.1/T-07.3 (ADR-0016) · id de la firma sellada sin conexión: el servidor no acepta dos veces el mismo sobre.
ALTER TABLE "Document" ADD COLUMN "offlineSignatureId" UUID;
CREATE UNIQUE INDEX "Document_offlineSignatureId_key" ON "Document"("offlineSignatureId");
