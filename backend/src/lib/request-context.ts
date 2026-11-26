import { AsyncLocalStorage } from 'async_hooks';

/** Contexto por petición HTTP (B6): el logger añade `requestId` a cada línea emitida mientras dura. */
interface RequestContext {
  requestId: string;
}

export const requestContext = new AsyncLocalStorage<RequestContext>();
