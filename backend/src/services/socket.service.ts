import { Server } from 'socket.io';
import { tenantRoom } from '../constants';
import { logger } from '../lib/logger';
import { onDocumentChange } from './webhook.service';

/**
 * Payload de los eventos `document:*` (L4): solo lo necesario para que la tablet actualice su lista.
 * Nunca datos del paciente (nombre de archivo, metadatos extraídos, rutas): la tablet pide el detalle por la API.
 */
export interface DocumentEventPayload {
  id: string;
  status: string;
  deviceGroup: string | null;
}

export const toDocumentEvent = (doc: { id: string; status: string; deviceGroup?: string | null }): DocumentEventPayload => ({
  id: doc.id,
  status: doc.status,
  deviceGroup: doc.deviceGroup ?? null,
});

class SocketServiceClass {
  private io: Server | null = null;

  init(ioInstance: Server) {
    this.io = ioInstance;
  }

  getIO(): Server {
    if (!this.io) {
      throw new Error('SocketService no ha sido inicializado.');
    }
    return this.io;
  }

  emitToTenant(tenantId: string, event: string, payload: unknown) {
    if (!this.io) {
      logger.warn(`[SocketService] Intento de emitir evento ${event} sin inicializar.`);
      return;
    }
    this.io.to(tenantRoom(tenantId)).emit(event, payload);
    logger.debug(`[Socket] Emitido evento ${event} a la sala tenant:${tenantId}`);
  }

  /** Emite un cambio de documento a su departamento con el payload mínimo (L4). */
  emitDocument(tenantId: string, event: 'document:new' | 'document:updated' | 'document:locked' | 'document:completed', doc: Parameters<typeof toDocumentEvent>[0]) {
    this.emitToTenant(tenantId, event, toDocumentEvent(doc));
    // D2: los mismos cambios de estado se avisan a los webhooks del departamento (asíncrono, nunca lanza)
    onDocumentChange(tenantId, event, doc);
  }
}

export const SocketService = new SocketServiceClass();
