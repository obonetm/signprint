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
      requestId?: string;
      /** D1: clave de la API v1 con la que se autenticó la petición */
      apiKey?: { id: string; name: string; scopes: string[] };
    }
  }
}

