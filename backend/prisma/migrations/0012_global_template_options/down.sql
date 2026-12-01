-- Reversión de 0012_global_template_options. Prisma no la ejecuta: se aplica a mano como app_migrator
-- y después se borra la fila de 0012 de _prisma_migrations (o se restaura la copia previa).
ALTER TABLE "GlobalTemplate"
  DROP COLUMN "keywords",
  DROP COLUMN "expirationHours",
  DROP COLUMN "requireFullRead";
