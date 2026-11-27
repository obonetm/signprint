import api, { API_BASE } from '../../../lib/api';
import { useIdleTimer } from '../../../hooks/useIdleTimer';
import type { useHandoff } from './useHandoff';

/** Inactividad: con el profesional, se libera el documento; con la tablet en manos del firmante, se le pide devolverla. */
const IDLE_PROFESSIONAL_SECONDS = 60;
const IDLE_SIGNER_SECONDS = 300;

/**
 * Aviso y vencimiento por inactividad en el editor de firma.
 *
 * `submitted`: la firma ya se envió o quedó en la cola sin conexión. Entonces la inactividad solo cierra el editor:
 * liberar la reserva haría que el servidor rechazara (409) la firma encolada al reenviarla, y habría que repetirla.
 */
export function useEditorIdle(documentId: string, onClose: () => void, handoff: ReturnType<typeof useHandoff>, locked: boolean, submitted = false) {
  const handleUnclaim = async () => {
    try {
      await api.delete(`${API_BASE}/api/documents/${documentId}/claim`);
    } catch (e) {
      console.error(e);
    }
    onClose();
  };

  // Con la tablet en manos del firmante nunca se cierra el documento (dejaría ver la bandeja): se le pide devolverla
  const onIdleTimeout = () => {
    if (submitted) onClose();
    else if (handoff.mode.kind === 'signer') handoff.finish();
    else if (!locked) void handleUnclaim();
  };
  return useIdleTimer({
    timeoutSeconds: locked ? IDLE_SIGNER_SECONDS : IDLE_PROFESSIONAL_SECONDS,
    warningSeconds: locked ? 15 : 5,
    onTimeout: onIdleTimeout,
  });
}
