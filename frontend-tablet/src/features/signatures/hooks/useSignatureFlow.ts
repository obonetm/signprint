import { useState, useCallback } from 'react';
import axios from 'axios';
import { SignatureSyncService, type SignaturePayload } from '../services/SignatureSyncService';
import { notify } from '../../../lib/notify';

type SubmitState = 'idle' | 'submitting' | 'success' | 'error';

interface UseSignatureFlowResult {
  submitState: SubmitState;
  errorMessage: string;
  submitSignature: (documentId: string, payload: SignaturePayload) => Promise<void>;
  resetError: () => void;
}

/**
 * Hook que encapsula el estado de la UI (isSubmitting, error, success)
 * durante el proceso de captura y envío de firma, delegando la lógica pesada
 * al SignatureSyncService.
 */
export function useSignatureFlow(): UseSignatureFlowResult {
  const [submitState, setSubmitState] = useState<SubmitState>('idle');
  const [errorMessage, setErrorMessage] = useState<string>('');

  const resetError = useCallback(() => {
    setErrorMessage('');
    setSubmitState('idle');
  }, []);

  const submitSignature = useCallback(async (documentId: string, payload: SignaturePayload) => {
    setSubmitState('submitting');
    setErrorMessage('');

    try {
      const outcome = await SignatureSyncService.submitSignature(documentId, payload);
      if (outcome === 'queued') {
        notify.info('Sin conexión con el servidor: la firma se ha guardado en la tablet y se enviará automáticamente.');
      } else if (outcome === 'sealPending') {
        // T-03.2c (ADR-0010): la firma está guardada; el sello de tiempo se añadirá en cuanto la TSA responda
        notify.info('Firma guardada. Pendiente del sello de tiempo: el documento se completará automáticamente.');
      }
      setSubmitState('success');
    } catch (err: unknown) {
      console.error('[useSignatureFlow] Error al enviar:', err);
      let msg = 'Error inesperado al enviar los campos.';
      
      if (axios.isAxiosError(err)) {
        msg = err.response?.data?.error ?? err.message;
      } else if (err instanceof Error) {
        msg = err.message;
      }
      
      setErrorMessage(msg);
      setSubmitState('error');
    }
  }, []);

  return {
    submitState,
    errorMessage,
    submitSignature,
    resetError,
  };
}
