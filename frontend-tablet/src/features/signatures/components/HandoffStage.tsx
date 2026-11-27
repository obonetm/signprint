import type { Document } from '../../../types/index';
import { PinVerification } from '../../../components/auth/PinVerification';
import { SignerIdentityDialog } from './SignerIdentityDialog';
import { HandoverScreen, ReturnScreen } from './HandoffScreens';
import type { SignerTexts } from '../i18n';
import type { DocSignerRole, SignerIdentity, SlotDef } from '../signers';
import type { useHandoff } from '../hooks/useHandoff';

interface HandoffStageProps {
  handoff: ReturnType<typeof useHandoff>;
  document: Document;
  handoffSlots: SlotDef[];
  signerIdentities: SignerIdentity[];
  signerName: (role: DocSignerRole) => string | null;
  requireFullRead: boolean;
  tx: SignerTexts;
  onConfirmIdentity: (identities: SignerIdentity[]) => void;
}

/** B3 · Traspaso: la pantalla que toca según en qué paso está la tablet (identificar, entregar, devolver, PIN). */
export function HandoffStage({ handoff, document, handoffSlots, signerIdentities, signerName, requireFullRead, tx, onConfirmIdentity }: HandoffStageProps) {
  const { mode } = handoff;
  switch (mode.kind) {
    case 'prepare':
      return (
        <SignerIdentityDialog
          slots={handoffSlots.filter(s => s.role === mode.role)}
          initial={signerIdentities}
          extractedMetadata={document.extractedMetadata}
          onConfirm={onConfirmIdentity}
          onCancel={handoff.cancel}
          confirmLabel="Continuar"
        />
      );
    case 'handover':
      return (
        <HandoverScreen
          role={mode.role}
          signerName={signerName(mode.role)}
          documentName={document.filename}
          requireFullRead={requireFullRead}
          onBegin={() => handoff.begin(mode.role)}
          onCancel={handoff.cancel}
        />
      );
    case 'return':
      return <ReturnScreen role={mode.role} onUnlock={handoff.askUnlock} title={tx.thanks} message={tx.handBack}/>;
    case 'unlock':
      return (
        <div className="fixed inset-0 z-[97]">
          <PinVerification
            title="Recuperar la tablet"
            subtitle={<>Introduzca su PIN para volver al documento como profesional.</>}
            onSuccess={handoff.unlocked}
            onCancel={handoff.cancelUnlock}
          />
        </div>
      );
    default:
      return null;
  }
}
