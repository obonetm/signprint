-- ADR-0020 (PD-08): auditoría solo de inserción y anclas horarias selladas por la TSA.
-- La ejecuta app_migrator (superusuario). La reversión está en down.sql (Prisma no la ejecuta).

-- ── T-08.1: AuditLog solo de inserción ──
-- Los roles de la aplicación ya no pueden modificar ni borrar la auditoría…
REVOKE UPDATE, DELETE ON "AuditLog" FROM app_user, app_superadmin;
-- …y el trigger lo impide también al dueño de la tabla. Solo un superusuario que desactive los triggers
-- (session_replication_role = replica) podría hacerlo: es lo que detectan las anclas selladas.
CREATE FUNCTION audit_log_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'La auditoría es solo de inserción (ADR-0020): no se puede % un registro.', lower(TG_OP)
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();

-- ── T-08.2: anclas ──
CREATE TABLE "AuditAnchor" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "fromSeq" INTEGER NOT NULL,
    "toSeq" INTEGER NOT NULL,
    "eventCount" INTEGER NOT NULL,
    "merkleRoot" TEXT NOT NULL,
    "prevAnchorHash" TEXT NOT NULL,
    "anchorHash" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "timestampStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "timestampToken" TEXT,
    "timestampedAt" TIMESTAMPTZ(3),
    "timestampAttempts" INTEGER NOT NULL DEFAULT 0,
    "timestampError" TEXT,
    CONSTRAINT "AuditAnchor_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AuditAnchor_status_check" CHECK ("timestampStatus" IN ('PENDING', 'STAMPED', 'NO_TSA')),
    CONSTRAINT "AuditAnchor_range_check" CHECK ("fromSeq" >= 1 AND "toSeq" >= "fromSeq" AND "eventCount" = "toSeq" - "fromSeq" + 1)
);
CREATE UNIQUE INDEX "AuditAnchor_anchorHash_key" ON "AuditAnchor"("anchorHash");
CREATE UNIQUE INDEX "AuditAnchor_tenantId_toSeq_key" ON "AuditAnchor"("tenantId", "toSeq");
CREATE INDEX "AuditAnchor_tenantId_timestampStatus_idx" ON "AuditAnchor"("tenantId", "timestampStatus");
ALTER TABLE "AuditAnchor" ADD CONSTRAINT "AuditAnchor_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RLS como el resto de tablas con tenantId (ADR-0011)
ALTER TABLE "AuditAnchor" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditAnchor" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "AuditAnchor" TO app_user
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY superadmin_all ON "AuditAnchor" TO app_superadmin USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON "AuditAnchor" TO app_user, app_superadmin;
REVOKE DELETE ON "AuditAnchor" FROM app_user, app_superadmin;

-- Un ancla no cambia salvo su sello de tiempo, y no se borra
CREATE FUNCTION audit_anchor_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Las anclas de auditoría no se borran (ADR-0020).' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."tenantId" <> OLD."tenantId" OR NEW."fromSeq" <> OLD."fromSeq" OR NEW."toSeq" <> OLD."toSeq"
     OR NEW."eventCount" <> OLD."eventCount" OR NEW."merkleRoot" <> OLD."merkleRoot"
     OR NEW."prevAnchorHash" <> OLD."prevAnchorHash" OR NEW."anchorHash" <> OLD."anchorHash"
     OR NEW."createdAt" <> OLD."createdAt" OR OLD."timestampStatus" = 'STAMPED' THEN
    RAISE EXCEPTION 'Un ancla de auditoría solo admite que se complete su sello de tiempo (ADR-0020).'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER audit_anchor_immutable BEFORE UPDATE OR DELETE ON "AuditAnchor"
  FOR EACH ROW EXECUTE FUNCTION audit_anchor_immutable();