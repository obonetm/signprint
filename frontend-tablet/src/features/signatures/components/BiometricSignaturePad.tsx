import { forwardRef, useImperativeHandle } from 'react';
import { useBiometricCanvas } from '../hooks/useBiometricCanvas';
import type { FieldCapture } from '../biometrics/capture';

export interface BiometricSignaturePadRef {
  /** Returns true if no strokes have been drawn */
  isEmpty: () => boolean;
  /** Clear all strokes */
  clear: () => void;
  /** Export the visual signature as a PNG data URL */
  toDataURL: (type?: string) => string;
  /** Captura biométrica completa del campo (muestras, perfil y estadísticas), o null si está vacío */
  getBiometricCapture: () => FieldCapture | null;
}

interface BiometricSignaturePadProps {
  /** Pen color (CSS) */
  penColor?: string;
  /** Line width in px */
  lineWidth?: number;
  /** Solo acepta lápiz (rechazo de dedo y palma) */
  penOnly?: boolean;
  /** Called when a stroke ends */
  onEnd?: () => void;
  /** CSS class for the wrapper div */
  className?: string;
  /** Inline styles for the wrapper div */
  style?: React.CSSProperties;
  /** Canvas props passthrough */
  canvasProps?: React.CanvasHTMLAttributes<HTMLCanvasElement>;
}

/**
 * BiometricSignaturePad — Captura de firma con datos biométricos.
 *
 * Usa Pointer Events para capturar, además del trazo, todas las muestras del hardware
 * (incluidas las coalescidas): presión, inclinación, altitud/acimut, giro, tipo de puntero
 * y tiempo de cada muestra. El formato está en `../biometrics/capture.ts`.
 */
const BiometricSignaturePad = forwardRef<BiometricSignaturePadRef, BiometricSignaturePadProps>(
  (
    {
      penColor = '#1e3a8a',
      lineWidth = 2.5,
      penOnly = false,
      onEnd,
      className = '',
      style,
      canvasProps,
    },
    ref
  ) => {
    const {
      canvasRef,
      handlePointerDown,
      handlePointerMove,
      handlePointerUp,
      handlePointerCancel,
      clearCanvas,
      isEmpty,
      toDataURL,
      getBiometricCapture
    } = useBiometricCanvas(penColor, lineWidth, onEnd, { penOnly });

    // ── Imperative handle ─────────────────────────────────────────────
    useImperativeHandle(
      ref,
      () => ({
        isEmpty,
        clear: clearCanvas,
        toDataURL: toDataURL,
        getBiometricCapture: getBiometricCapture,
      }),
      [isEmpty, clearCanvas, toDataURL, getBiometricCapture]
    );

    return (
      <div className={className} style={style}>
        <canvas
          ref={canvasRef}
          {...canvasProps}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onPointerLeave={handlePointerCancel}
          style={{
            touchAction: 'none',
            cursor: 'crosshair',
            width: '100%',
            height: '100%',
            ...canvasProps?.style,
          }}
        />
      </div>
    );
  }
);

BiometricSignaturePad.displayName = 'BiometricSignaturePad';

export default BiometricSignaturePad;
