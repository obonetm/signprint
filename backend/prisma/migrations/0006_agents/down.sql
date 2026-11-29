-- Reversión de 0006_agents (T-05.1). Prisma no la ejecuta: se aplica a mano como app_migrator
-- y después se borra la fila de 0006 de _prisma_migrations (o se restaura la copia previa).
-- Los agentes registrados y sus códigos se pierden: los certificados ya emitidos dejarían de poder autenticarse.
DROP TABLE "AgentEnrollmentCode";
DROP TABLE "Agent";