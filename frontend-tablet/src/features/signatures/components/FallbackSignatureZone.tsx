import type { RefObject } from 'react';
import { PenLine } from 'lucide-react';
import BiometricSignaturePad, { type BiometricSignaturePadRef } from './BiometricSignaturePad';
import { FALLBACK_FIELD } from '../editorRules';

interface FallbackSignatureZoneProps {
  hasSigned: boolean;
  editable: boolean;
  readingBlocked: boolean;
  containerWidth: number;
  sigCanvasRefs: RefObject<Record<string, BiometricSignaturePadRef | null>>;
  onSignEnd: () => void;
}

/** Firma libre del paciente bajo el PDF (documento sin plantilla). */
export function FallbackSignatureZone({ hasSigned, editable, readingBlocked, containerWidth, sigCanvasRefs, onSignEnd }: FallbackSignatureZoneProps) {
  return (
    <div
      id="signature-zone"
      className={[
        'relative w-full mt-6 mb-8 mx-4 rounded-xl overflow-hidden',
        'border-2 border-dashed',
        hasSigned ? 'border-blue-400/60' : 'border-hairline/70',
        'bg-white/70 shadow-black/5',
        editable ? '' : 'opacity-60',
      ].join(' ')}
      style={{ maxWidth: Math.min(containerWidth - 32, 680) }}
    >
      <div className="flex items-center gap-2 px-4 pt-3 pb-2">
        <PenLine size={13} className="text-blue-400"/>
        <p className="text-xs font-semibold text-text-secondary">Área de firma del paciente (Sin Plantilla)</p>
        {hasSigned && <span className="ml-auto text-[10px] font-medium text-emerald-500 bg-emerald-50 px-2 py-0.5 rounded-full">Firmado</span>}
      </div>
      <div className={editable ? '' : 'pointer-events-none'}>
        <BiometricSignaturePad
          ref={(ref) => { sigCanvasRefs.current[FALLBACK_FIELD] = ref; }}
          onEnd={onSignEnd}
          penColor="#1e3a8a"
          className="w-full"
          style={{ height: 200 }}
          canvasProps={{ id: 'signature-canvas', 'aria-label': 'Canvas para la firma del paciente' }}
        />
      </div>
      {!hasSigned && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none mt-8">
          <p className="text-sm text-text-muted select-none">
            {editable ? '✍️  Firme aquí' : readingBlocked ? 'Lea todas las páginas para poder firmar' : 'Lo firma el paciente: entréguele la tablet'}
          </p>
        </div>
      )}
      <div className="mx-4 mb-4 border-t border-hairline/50"/>
    </div>
  );
}
