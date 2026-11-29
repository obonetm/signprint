-- PD-02 · T-02.3a · Row-Level Security (ADR-0011, opción B).
--
-- Roles (globales del servidor: se crean solo si no existen, porque cada BD de test se copia de una plantilla):
--   clinicsign_app  LOGIN, NOINHERIT, sin privilegios propios: la conexión del backend. Sin SET ROLE no puede leer nada.
--   app_user        NOLOGIN: datos de un departamento, según app.tenant_id (políticas tenant_isolation).
--   app_superadmin  NOLOGIN: todas las filas (políticas superadmin_all), SIN BYPASSRLS para que siga siendo auditable.
-- La contraseña de clinicsign_app la fija db-migrate.sh con el secreto db_app_password (no puede ir en una migración).
-- Las migraciones las ejecuta el superusuario del contenedor (app_migrator).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    CREATE ROLE app_user NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_superadmin') THEN
    CREATE ROLE app_superadmin NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinicsign_app') THEN
    CREATE ROLE clinicsign_app LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

GRANT app_user, app_superadmin TO clinicsign_app;
DO $$ BEGIN EXECUTE format('GRANT CONNECT ON DATABASE %I TO clinicsign_app', current_database()); END $$;

GRANT USAGE ON SCHEMA public TO app_user, app_superadmin;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_user, app_superadmin;
REVOKE ALL ON "_prisma_migrations" FROM app_user, app_superadmin;
-- Las tablas de migraciones futuras heredan los mismos permisos
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_user, app_superadmin;


ALTER TABLE "Device" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Device" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Device" TO app_user
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY superadmin_all ON "Device" TO app_superadmin USING (true) WITH CHECK (true);

ALTER TABLE "ApiKey" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ApiKey" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ApiKey" TO app_user
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY superadmin_all ON "ApiKey" TO app_superadmin USING (true) WITH CHECK (true);

ALTER TABLE "Webhook" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Webhook" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Webhook" TO app_user
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY superadmin_all ON "Webhook" TO app_superadmin USING (true) WITH CHECK (true);

ALTER TABLE "WebhookDelivery" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WebhookDelivery" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "WebhookDelivery" TO app_user
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY superadmin_all ON "WebhookDelivery" TO app_superadmin USING (true) WITH CHECK (true);

ALTER TABLE "Document" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Document" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Document" TO app_user
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY superadmin_all ON "Document" TO app_superadmin USING (true) WITH CHECK (true);

ALTER TABLE "AuditLog" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditLog" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "AuditLog" TO app_user
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY superadmin_all ON "AuditLog" TO app_superadmin USING (true) WITH CHECK (true);

ALTER TABLE "Template" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Template" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Template" TO app_user
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY superadmin_all ON "Template" TO app_superadmin USING (true) WITH CHECK (true);

ALTER TABLE "User" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "User" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "User" TO app_user
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY superadmin_all ON "User" TO app_superadmin USING (true) WITH CHECK (true);

ALTER TABLE "Setting" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Setting" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Setting" TO app_user
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY superadmin_all ON "Setting" TO app_superadmin USING (true) WITH CHECK (true);

ALTER TABLE "DeviceMapping" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DeviceMapping" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "DeviceMapping" TO app_user
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY superadmin_all ON "DeviceMapping" TO app_superadmin USING (true) WITH CHECK (true);

ALTER TABLE "SignatureSlot" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SignatureSlot" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "SignatureSlot" TO app_user
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY superadmin_all ON "SignatureSlot" TO app_superadmin USING (true) WITH CHECK (true);

ALTER TABLE "BiometricKey" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "BiometricKey" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "BiometricKey" TO app_user
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY superadmin_all ON "BiometricKey" TO app_superadmin USING (true) WITH CHECK (true);

ALTER TABLE "PendingSeal" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PendingSeal" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "PendingSeal" TO app_user
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY superadmin_all ON "PendingSeal" TO app_superadmin USING (true) WITH CHECK (true);

-- Tenant: un departamento solo ve su propia fila; crear o borrar departamentos es de app_superadmin
ALTER TABLE "Tenant" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Tenant" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON "Tenant" FOR SELECT TO app_user USING ("id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_self_update ON "Tenant" FOR UPDATE TO app_user USING ("id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY superadmin_all ON "Tenant" TO app_superadmin USING (true) WITH CHECK (true);

-- TemplateRule no tiene tenantId: hereda el de su plantilla (la subconsulta ya pasa por la RLS de Template)
ALTER TABLE "TemplateRule" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TemplateRule" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "TemplateRule" TO app_user
  USING (EXISTS (SELECT 1 FROM "Template" t WHERE t."id" = "templateId"))
  WITH CHECK (EXISTS (SELECT 1 FROM "Template" t WHERE t."id" = "templateId"));
CREATE POLICY superadmin_all ON "TemplateRule" TO app_superadmin USING (true) WITH CHECK (true);

-- SuperAdmin y GlobalTemplate son globales: app_user no tiene ninguna política, así que no ve ni toca nada
ALTER TABLE "SuperAdmin" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SuperAdmin" FORCE ROW LEVEL SECURITY;
CREATE POLICY superadmin_all ON "SuperAdmin" TO app_superadmin USING (true) WITH CHECK (true);
ALTER TABLE "GlobalTemplate" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "GlobalTemplate" FORCE ROW LEVEL SECURITY;
CREATE POLICY superadmin_all ON "GlobalTemplate" TO app_superadmin USING (true) WITH CHECK (true);
