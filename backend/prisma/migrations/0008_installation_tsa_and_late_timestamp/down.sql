-- Reversión de 0008_installation_tsa_and_late_timestamp (ADR-0017). Prisma no la ejecuta: se aplica a mano como
-- app_migrator y después se borra la fila de 0008 de _prisma_migrations (o se restaura la copia previa).
-- Se pierde la configuración de TSA de la pantalla (credenciales incluidas): habría que volver a escribirla.
DROP INDEX "Document_tenantId_lateTimestampPending_idx";
ALTER TABLE "Document" DROP COLUMN "lateTimestampAt";
ALTER TABLE "Document" DROP COLUMN "lateTimestampPending";
DROP TABLE "InstallationSetting";
