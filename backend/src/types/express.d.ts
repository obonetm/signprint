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
    }
  }
}

