import { Tenant } from '@prisma/client';
import type { CurrentUser } from './auth';

declare global {
  namespace Express {
    interface Request {
      tenantId: string;
      tenantName?: string;
      tenant?: Tenant | null;
      currentUser?: CurrentUser;
      operatorId?: string;
      /** ADR-0009: la petición la hace el agente de ingesta con la clave del departamento (allowLocalhostOrAuth) */
      isLocalAgent?: boolean;
      /** T-05.2b: id del agente que se autenticó con su certificado de cliente (mTLS) */
      agentId?: string;
      /** SEC-7: `iat` (segundos) del token de sesión; sirve para exigir un PIN reciente */
      authenticatedAt?: number;
      requestId?: string;
      /** D1: clave de la API v1 con la que se autenticó la petición */
      apiKey?: { id: string; name: string; scopes: string[] };
    }
  }
}

