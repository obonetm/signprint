-- H-1: cambio forzoso del secreto inicial o asignado por otro (usuario, departamento y SuperAdmin).
-- Las cuentas existentes quedan en false: no se bloquea a nadie al actualizar.
ALTER TABLE "User" ADD COLUMN "mustChangeSecret" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Tenant" ADD COLUMN "mustChangeSecret" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "SuperAdmin" ADD COLUMN "mustChangeSecret" BOOLEAN NOT NULL DEFAULT false;
