-- Reversión de 0011_audit_append_only_and_anchors (ADR-0020). Prisma no la ejecuta: se aplica a mano como app_migrator
-- y después se borra la fila de 0011 de _prisma_migrations. Las anclas se pierden (la cadena de hash sigue intacta).

DROP TRIGGER IF EXISTS audit_anchor_immutable ON "AuditAnchor";
DROP FUNCTION IF EXISTS audit_anchor_immutable();
DROP TABLE IF EXISTS "AuditAnchor";

DROP TRIGGER IF EXISTS audit_log_append_only ON "AuditLog";
DROP FUNCTION IF EXISTS audit_log_append_only();
GRANT UPDATE, DELETE ON "AuditLog" TO app_user, app_superadmin;