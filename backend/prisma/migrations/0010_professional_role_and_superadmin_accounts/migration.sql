-- ADR-0018: un solo rol de firma («professional») con categoría obligatoria, sin perfiles IT en los departamentos
-- (los administra el SuperAdmin) y varias cuentas SuperAdmin que se pueden desactivar.
-- La ejecuta app_migrator (superusuario del contenedor): las UPDATE no están sujetas a la RLS.
-- La reversión está en down.sql (Prisma no la ejecuta).

-- Categoría del profesional: informativa, no da permisos (médico, enfermero o administrativo)
ALTER TABLE "User" ADD COLUMN "category" TEXT NOT NULL DEFAULT 'nurse';
-- Cuenta activa: los perfiles IT que hubiera se desactivan, no se borran (su autoría sigue en la auditoría)
ALTER TABLE "User" ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true;

UPDATE "User" SET "category" = "role" WHERE "role" IN ('doctor', 'nurse', 'administrative');
UPDATE "User" SET "role" = 'professional' WHERE "role" IN ('doctor', 'nurse', 'administrative');
UPDATE "User" SET "isActive" = false, "tokenVersion" = "tokenVersion" + 1 WHERE "role" = 'IT';

ALTER TABLE "User" ALTER COLUMN "role" SET DEFAULT 'professional';
ALTER TABLE "User" ADD CONSTRAINT "User_category_check" CHECK ("category" IN ('doctor', 'nurse', 'administrative'));

-- Varias cuentas SuperAdmin, todas iguales; una desactivada no puede entrar
ALTER TABLE "SuperAdmin" ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true;