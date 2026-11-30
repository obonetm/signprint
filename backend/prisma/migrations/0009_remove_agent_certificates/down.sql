-- Reversión de 0009_remove_agent_certificates (ADR-0019). Prisma no la ejecuta: se aplica a mano como app_migrator
-- y después se borra la fila de 0009 de _prisma_migrations (o se restaura la copia previa). Recrea las tablas de
-- 0006_agents vacías: los agentes registrados antes de 0009 no se recuperan (habría que registrarlos de nuevo).


CREATE TABLE "Agent" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "hostname" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "certSerial" TEXT NOT NULL,
    "certNotAfter" TIMESTAMPTZ(3) NOT NULL,
    "agentVersion" TEXT,
    "lastSeenAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMPTZ(3),
    "revokedBy" TEXT,
    CONSTRAINT "Agent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentEnrollmentCode" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "codeHash" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "usedAt" TIMESTAMPTZ(3),
    "agentId" UUID,
    CONSTRAINT "AgentEnrollmentCode_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AgentEnrollmentCode_codeHash_key" ON "AgentEnrollmentCode"("codeHash");
CREATE INDEX "AgentEnrollmentCode_tenantId_idx" ON "AgentEnrollmentCode"("tenantId");
CREATE INDEX "Agent_tenantId_status_idx" ON "Agent"("tenantId", "status");
CREATE INDEX "Agent_certSerial_idx" ON "Agent"("certSerial");

ALTER TABLE "Agent" ADD CONSTRAINT "Agent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AgentEnrollmentCode" ADD CONSTRAINT "AgentEnrollmentCode_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Agent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Agent" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Agent" TO app_user
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY superadmin_all ON "Agent" TO app_superadmin USING (true) WITH CHECK (true);

ALTER TABLE "AgentEnrollmentCode" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AgentEnrollmentCode" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "AgentEnrollmentCode" TO app_user
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY superadmin_all ON "AgentEnrollmentCode" TO app_superadmin USING (true) WITH CHECK (true);