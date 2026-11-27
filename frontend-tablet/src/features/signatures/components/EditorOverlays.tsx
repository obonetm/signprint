import type { Document } from '../../../types/index';
import type { useDocumentEditor } from '../hooks/useDocumentEditor';
import type { SignerTexts } from '../i18n';
import type { DocSignerRole } from '../signers';
import { SignerIdentityDialog } from './SignerIdentityDialog';
import { Magnifier } from './HandoffScreens';
import { RejectConsentDialog, VerbalReasonDialog } from './ConsentDialogs';
import { HandoffStage } from './HandoffStage';
import { IdleWarning, JustificationDialog, SubmittingOverlay } from './EditorDialogs';

interface EditorOverlaysProps {
  editor: ReturnType<typeof useDocumentEditor>;
  document: Document;
  tx: SignerTexts;
  signerName: (role: DocSignerRole) => string | null;
  /** B4: diálogo de negativa abierto por el firmante. */
  rejectDialogOpen: boolean;
  onRejectDialogClose: () => void;
  /** A3: texto de la justificación (lo guarda el editor). */
  justification: string;
  onJustificationChange: (value: string) => void;
  /** B3: vista ampliada (solo con el PDF descargado). */
  magnifier: {
    open: boolean;
    file: Blob | null;
    page: number;
    numPages: number;
    onPage: (page: number) => void;
    speaking: boolean;
    speechAvailable: boolean;
    onToggleSpeech: () => void;
    onClose: () => void;
  };
}

/** Capas y diálogos sobre el editor, en el orden de apilado de siempre: envío, traspaso, negativa, lupa, identificación, justificación e inactividad. */
export function EditorOverlays({
  editor, document, tx, signerName, rejectDialogOpen, onRejectDialogClose, justification, onJustificationChange, magnifier,
}: EditorOverlaysProps) {
  const { handoff, rejection, isSubmitting, signerIdentities } = editor;
  const { mode } = handoff;
  return (
    <>
      {isSubmitting && <SubmittingOverlay/>}

      <HandoffStage
        handoff={handoff} document={document} handoffSlots={editor.handoffSlots} signerIdentities={signerIdentities}
        signerName={signerName} requireFullRead={editor.requireFullRead} tx={tx} onConfirmIdentity={editor.confirmPreparedIdentity}
      />
      {rejectDialogOpen && mode.kind === 'signer' && (
        <RejectConsentDialog
          texts={tx}
          onReject={(reason, willSign) => { onRejectDialogClose(); editor.rejectConsent(reason, willSign); }}
          onCancel={onRejectDialogClose}
        />
      )}
      {editor.reasonRequest && rejection && !isSubmitting && (
        <VerbalReasonDialog role={rejection.role} initialReason={rejection.reason} onConfirm={editor.confirmRejectionReason} onCancel={editor.dismissReason}/>
      )}
      {magnifier.open && magnifier.file && (
        <Magnifier
          file={magnifier.file}
          page={magnifier.page}
          numPages={magnifier.numPages}
          onPage={magnifier.onPage}
          speaking={magnifier.speaking}
          onToggleSpeech={magnifier.onToggleSpeech}
          speechAvailable={magnifier.speechAvailable}
          onClose={magnifier.onClose}
          texts={tx}
        />
      )}

      {editor.identityRequest && !isSubmitting && (
        <SignerIdentityDialog
          slots={editor.identityRequest}
          initial={signerIdentities}
          extractedMetadata={document.extractedMetadata}
          onConfirm={editor.confirmIdentities}
          onCancel={editor.cancelIdentity}
        />
      )}

      {editor.justificationRequest && !isSubmitting && (
        <JustificationDialog
          shortfalls={editor.justificationRequest}
          justification={justification}
          onChange={onJustificationChange}
          onCancel={() => { editor.cancelJustification(); onJustificationChange(''); }}
          onConfirm={text => { void editor.handleConfirm({ justification: text }); }}
        />
      )}

      {editor.isWarning && <IdleWarning locked={editor.locked} remainingSeconds={editor.remainingWarningTime} texts={tx}/>}
    </>
  );
}
