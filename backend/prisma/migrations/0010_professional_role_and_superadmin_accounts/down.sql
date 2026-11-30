-- Reversión de 0010_professional_role_and_superadmin_accounts (ADR-0018). Prisma no la ejecuta: se aplica a mano como
-- app_migrator y después se borra la fila de 0010 de _prisma_migrations (o se restaura la copia previa).
-- Los profesionales recuperan su rol según la categoría; los perfiles IT desactivados se reactivan.

ALTER TABLE "SuperAdmin" DROP COLUMN "isActive";

ALTER TABLE "User" DROP CONSTRAINT "User_category_check";
ALTER TABLE "User" ALTER COLUMN "role" SET DEFAULT 'nurse';
UPDATE "User" SET "role" = "category" WHERE "role" = 'professional';
ALTER TABLE "User" DROP COLUMN "isActive";
ALTER TABLE "User" DROP COLUMN "category";