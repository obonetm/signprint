-- ADR-0018: el agente Windows deja de tener certificado propio. Se retiran el registro de agentes y sus códigos
-- (creados en 0006_agents). El agente se autentica con la clave del agente de su departamento.
DROP TABLE "AgentEnrollmentCode";
DROP TABLE "Agent";
