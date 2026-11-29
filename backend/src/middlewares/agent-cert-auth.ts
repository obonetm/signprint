import type { NextFunction, Request, Response } from 'express';
import prisma from '../lib/prisma';
import { logger } from '../lib/logger';
import { LOCAL_AGENT_OPERATOR_ID } from '../constants';
import { runAsTenant, tenantStore } from '../lib/tenant-context';
import { authenticateAgentCertificate } from '../services/agent.service';
import { AppError, sendError } from '../errors';

/** Cabeceras que nginx escribe SIEMPRE (las borra o sobrescribe en cualquier otra ruta): nginx-proxy.conf. */
export const CLIENT_CERT_HEADER = 'x-client-cert';
export const CLIENT_VERIFY_HEADER = 'x-client-verify';
const MAX_CERT_HEADER_CHARS = 8192;

/**
 * T-05.2b: autentica al agente por el certificado de cliente que nginx ya verificó (mTLS). El departamento y el agente
 * salen EXCLUSIVAMENTE del certificado (SAN): se ignoran X-Tenant-Id y cualquier tenant del cuerpo.
 *
 * Defensa en profundidad: aunque nginx ya comprobó la cadena, el backend repite la comprobación contra la CA de agentes,
 * la vigencia, el SAN y que el agente siga ACTIVO en la BD con el mismo número de serie (revocación al instante).
 * Solo debe montarse en rutas que nginx expone con `ssl_verify_client`; en el resto nginx borra estas cabeceras.
 */
export async function requireAgentCertificate(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const verify = req.headers[CLIENT_VERIFY_HEADER];
    const raw = req.headers[CLIENT_CERT_HEADER];
    if (verify !== 'SUCCESS' || typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_CERT_HEADER_CHARS) {
      res.status(401).json({ error: 'Se requiere el certificado de cliente del agente.' });
      return;
    }

    let pem: string;
    try {
      pem = decodeURIComponent(raw); // $ssl_client_escaped_cert: PEM codificado como URL
    } catch {
      res.status(401).json({ error: 'Certificado de cliente no válido.' });
      return;
    }

    const identity = await authenticateAgentCertificate(pem);
    if (!identity) {
      logger.warn('[Agente] Certificado de cliente rechazado (CA, vigencia, SAN o agente revocado).');
      res.status(401).json({ error: 'Certificado de agente no válido o revocado.' });
      return;
    }

    const tenant = await runAsTenant(identity.tenantId, () => prisma.tenant.findUnique({ where: { id: identity.tenantId } }));
    if (!tenant) {
      res.status(401).json({ error: 'Departamento no encontrado.' });
      return;
    }
    if (!tenant.isActive) {
      throw new AppError('Este departamento está temporalmente desactivado. Contacte con soporte.', 403);
    }

    req.tenantId = tenant.id;
    req.tenantName = tenant.name;
    req.tenant = tenant;
    req.agentId = identity.agentId;
    req.isLocalAgent = true;
    req.operatorId = LOCAL_AGENT_OPERATOR_ID;

    const version = req.headers['x-agent-version'];
    await runAsTenant(tenant.id, () => prisma.agent.updateMany({
      where: { id: identity.agentId, tenantId: tenant.id },
      data: {
        lastSeenAt: new Date(),
        ...(typeof version === 'string' && /^[0-9A-Za-z.+-]{1,32}$/.test(version) ? { agentVersion: version } : {}),
      },
    }));

    tenantStore.run({ tenantId: tenant.id }, () => next());
  } catch (error) {
    sendError(res, error, 'Error interno al autenticar el agente.');
  }
}
