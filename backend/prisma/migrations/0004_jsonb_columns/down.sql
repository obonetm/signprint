-- Reversión de 0004_jsonb_columns (T-02.1d). Prisma no la ejecuta: se aplica a mano como app_migrator y después se
-- borra la fila de 0004 de _prisma_migrations (o se restaura la copia previa). Una cadena JSON (la marca de la
-- purga RGPD) vuelve a su texto sin comillas; el resto, a su representación de jsonb (claves reordenadas, sin
-- los espacios originales; semánticamente igual). Si hubo que revertir tras firmar, la huella de evidencias no
-- depende de este texto (se calcula sobre el PDF y la cadena de auditoría), pero conviene verificar la cadena.

ALTER TABLE "WebhookDelivery" ALTER COLUMN "payload" TYPE TEXT USING ("payload"::text);

ALTER TABLE "Template" ALTER COLUMN "schemaJson" TYPE TEXT USING ("schemaJson"::text);
ALTER TABLE "GlobalTemplate" ALTER COLUMN "schemaJson" TYPE TEXT USING ("schemaJson"::text);

ALTER TABLE "Document" ALTER COLUMN "extractedMetadata" TYPE TEXT
    USING (CASE WHEN jsonb_typeof("extractedMetadata") = 'string' THEN "extractedMetadata" #>> '{}' ELSE "extractedMetadata"::text END);
ALTER TABLE "Document" ALTER COLUMN "evidenceJson" TYPE TEXT
    USING (CASE WHEN jsonb_typeof("evidenceJson") = 'string' THEN "evidenceJson" #>> '{}' ELSE "evidenceJson"::text END);
ALTER TABLE "Document" ALTER COLUMN "sealJson" TYPE TEXT USING ("sealJson"::text);
ALTER TABLE "Document" ALTER COLUMN "previousPdfSha256s" TYPE TEXT USING ("previousPdfSha256s"::text);
ALTER TABLE "Document" ALTER COLUMN "previousPdfPaths" TYPE TEXT USING ("previousPdfPaths"::text);
