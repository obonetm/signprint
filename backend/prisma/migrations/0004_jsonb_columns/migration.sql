-- T-02.1d: los campos que guardaban JSON como texto pasan a jsonb.
-- Afecta a: WebhookDelivery.payload, Document.{extractedMetadata, evidenceJson, sealJson, previousPdfSha256s,
-- previousPdfPaths}, Template.schemaJson y GlobalTemplate.schemaJson. Device.capabilities NO cambia: es texto libre.
-- La reversión está en down.sql (Prisma no la ejecuta).
--
-- La purga RGPD dejó en extractedMetadata y evidenceJson el texto "[GDPR_PURGED]", que no es JSON: se convierte en
-- la cadena JSON "[GDPR_PURGED]" (to_jsonb). Cualquier otro valor que no sea JSON válido hace fallar el ALTER sin
-- cambiar nada (DDL transaccional): no se corrige en silencio. jsonb normaliza el texto (orden de claves, espacios).
-- RLS: las políticas solo miran tenantId; estas columnas no tienen índices ni restricciones.

ALTER TABLE "WebhookDelivery" ALTER COLUMN "payload" TYPE JSONB USING ("payload"::jsonb);

ALTER TABLE "Template" ALTER COLUMN "schemaJson" TYPE JSONB USING ("schemaJson"::jsonb);
ALTER TABLE "GlobalTemplate" ALTER COLUMN "schemaJson" TYPE JSONB USING ("schemaJson"::jsonb);

ALTER TABLE "Document" ALTER COLUMN "extractedMetadata" TYPE JSONB
    USING (CASE WHEN "extractedMetadata" = '[GDPR_PURGED]' THEN to_jsonb("extractedMetadata") ELSE "extractedMetadata"::jsonb END);
ALTER TABLE "Document" ALTER COLUMN "evidenceJson" TYPE JSONB
    USING (CASE WHEN "evidenceJson" = '[GDPR_PURGED]' THEN to_jsonb("evidenceJson") ELSE "evidenceJson"::jsonb END);
ALTER TABLE "Document" ALTER COLUMN "sealJson" TYPE JSONB USING ("sealJson"::jsonb);
ALTER TABLE "Document" ALTER COLUMN "previousPdfSha256s" TYPE JSONB USING ("previousPdfSha256s"::jsonb);
ALTER TABLE "Document" ALTER COLUMN "previousPdfPaths" TYPE JSONB USING ("previousPdfPaths"::jsonb);
