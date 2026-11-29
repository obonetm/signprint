import { useCallback, useState } from 'react';
import api from '../../../lib/api';
import { apiErrorMessage } from '../../../lib/api-error';
import { notify } from '../../../lib/notify';
import { sessionStore } from '../../../lib/session';
import type { Document } from '../../../types/index';

/** Identidad de la tablet: la asigna el servidor al emparejarla (H-2); si aún no la hay, se genera una local. */
function tabletIdentity(): string {
  let tabletId = sessionStore.get('device_tablet_id');
  if (!tabletId) {
    tabletId = `TABLET-${crypto.randomUUID ? crypto.randomUUID().split('-')[0].toUpperCase() : Math.random().toString(36).substring(2, 10).toUpperCase()}`;
    sessionStore.set('device_tablet_id', tabletId);
  }
  return tabletId;
}

/**
 * Abrir un documento para firmarlo: primero se pide el PIN del profesional; después se reclama en el servidor
 * (queda bloqueado para este profesional y esta tablet) y se abre el editor. Antes vivía dentro de App.tsx (fase 10c).
 * Solo para profesionales sanitarios: IT no reclama documentos (D3, ADR-0009) y los abre en DocumentPreview.
 */
export function useClaimDocument(onClaimed: (doc: Document) => void) {
  // Documento pendiente de verificar el PIN (modo quiosco)
  const [docToVerify, setDocToVerify] = useState<string | null>(null);

  const selectDocument = useCallback(async (id: string, operatorId?: string) => {
    // Sin un profesional confirmado con su PIN no se reclama nada (L2): nunca un operador por defecto
    if (!operatorId) {
      setDocToVerify(id);
      return;
    }

    const tabletId = tabletIdentity();
    const finalOperatorId = operatorId;

    try {
      const { data } = await api.post<{ document: Document; signNonce?: string }>(
        `/api/documents/${id}/claim`,
        { tabletId, operatorId: finalOperatorId }
      );
      setDocToVerify(null);
      // A2: el nonce del reclamo acompaña al documento hasta la firma (vincula el vector biométrico)
      onClaimed({ ...data.document, signNonce: data.signNonce });
    } catch (err: unknown) {
      console.error('[App] Error al reclamar documento:', err);
      notify.error(apiErrorMessage(err, 'Error al intentar abrir el documento. Es posible que ya no esté disponible.'));
      setDocToVerify(null);
    }
  }, [onClaimed]);

  return { docToVerify, setDocToVerify, selectDocument };
}
