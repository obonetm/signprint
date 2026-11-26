import { useRef, useState, useCallback, useEffect } from 'react';
import {
  acceptsPointer,
  buildFieldCapture,
  expandCoalesced,
  MAX_SAMPLES_PER_FIELD,
  normalizePointerType,
  sampleFromEvent,
  type BiometricSample,
  type BiometricStroke,
  type FieldCapture,
  type PointerEventLike,
} from '../biometrics/capture';

export interface BiometricCanvasOptions {
  /** Solo acepta lápiz (rechaza dedo y palma). Lo fijará la política de la plantilla (A3). */
  penOnly?: boolean;
}

export function useBiometricCanvas(penColor: string, lineWidth: number, onEnd?: () => void, options: BiometricCanvasOptions = {}) {
  const { penOnly = false } = options;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const strokesRef = useRef<BiometricStroke[]>([]);
  const currentStrokeRef = useRef<BiometricStroke | null>(null);
  /** `timeStamp` del primer contacto desde el último borrado: origen temporal de la captura. */
  const originRef = useRef<number | null>(null);
  const sampleCountRef = useRef(0);
  const truncatedRef = useRef(false);
  /** Rechazo de palma: tras ver un lápiz en este campo, se ignoran los toques. */
  const penSeenRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const [hasStrokes, setHasStrokes] = useState(false);

  const widthFor = useCallback((pressure: number) => lineWidth * (0.4 + (pressure > 0 ? pressure : 0.5) * 1.2), [lineWidth]);

  // ── Redibujado ────────────────────────────────────────────────────
  const redrawAllStrokes = useCallback(
    (ctx: CanvasRenderingContext2D) => {
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);

      for (const stroke of strokesRef.current) {
        const s = stroke.samples;
        for (let i = 1; i < s.length; i++) {
          ctx.beginPath();
          ctx.lineWidth = widthFor(s[i][3]);
          ctx.moveTo(s[i - 1][1], s[i - 1][2]);
          ctx.lineTo(s[i][1], s[i][2]);
          ctx.stroke();
        }
      }
      ctx.lineWidth = lineWidth;
    },
    [lineWidth, widthFor]
  );

  // ── Preparación del lienzo ────────────────────────────────────────
  const setupCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;

    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = penColor;
    ctx.lineWidth = lineWidth;
    ctxRef.current = ctx;

    if (strokesRef.current.length > 0) {
      redrawAllStrokes(ctx);
    }
  }, [penColor, lineWidth, redrawAllStrokes]);

  useEffect(() => {
    setupCanvas();

    const observer = new ResizeObserver(() => {
      setupCanvas();
    });

    if (canvasRef.current) {
      observer.observe(canvasRef.current);
    }

    return () => observer.disconnect();
  }, [setupCanvas]);

  // ── Muestras ──────────────────────────────────────────────────────
  /** Añade muestras al trazo en curso (respetando el tope) y las dibuja. */
  const addSamples = useCallback(
    (events: PointerEventLike[]) => {
      const canvas = canvasRef.current;
      const stroke = currentStrokeRef.current;
      if (!canvas || !stroke || originRef.current === null) return;
      const rect = canvas.getBoundingClientRect();
      const ctx = ctxRef.current;

      for (const ev of events) {
        if (sampleCountRef.current >= MAX_SAMPLES_PER_FIELD) {
          truncatedRef.current = true;
          return;
        }
        const sample: BiometricSample = sampleFromEvent(ev, rect, originRef.current);
        stroke.samples.push(sample);
        sampleCountRef.current++;

        const prev = lastPointRef.current;
        if (ctx && prev) {
          ctx.beginPath();
          ctx.lineWidth = widthFor(sample[3]);
          ctx.moveTo(prev.x, prev.y);
          ctx.lineTo(sample[1], sample[2]);
          ctx.stroke();
        }
        lastPointRef.current = { x: sample[1], y: sample[2] };
      }
    },
    [widthFor]
  );

  // ── Manejadores de puntero ────────────────────────────────────────
  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (activePointerIdRef.current !== null) return;

      const kind = normalizePointerType(e.pointerType);
      if (!acceptsPointer(kind, { penOnly, penSeen: penSeenRef.current })) return;

      e.preventDefault();
      const canvas = canvasRef.current;
      if (!canvas) return;

      canvas.setPointerCapture(e.pointerId);
      activePointerIdRef.current = e.pointerId;
      if (kind === 'pen') penSeenRef.current = true;

      const native = e.nativeEvent as PointerEventLike;
      if (originRef.current === null) originRef.current = native.timeStamp;

      currentStrokeRef.current = { pointerType: kind, samples: [] };
      lastPointRef.current = null;
      addSamples([native]);
    },
    [penOnly, addSamples]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (activePointerIdRef.current !== e.pointerId) return;
      e.preventDefault();
      // Todas las muestras que el navegador agrupó desde el último evento, no solo la última
      addSamples(expandCoalesced(e.nativeEvent as PointerEventLike));
    },
    [addSamples]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (activePointerIdRef.current !== e.pointerId) return;
      e.preventDefault();

      // La muestra de levantamiento marca el final del trazo (tiempo de despegue)
      addSamples([e.nativeEvent as PointerEventLike]);
      activePointerIdRef.current = null;

      const canvas = canvasRef.current;
      if (canvas) {
        canvas.releasePointerCapture(e.pointerId);
      }

      const stroke = currentStrokeRef.current;
      currentStrokeRef.current = null;
      lastPointRef.current = null;
      if (stroke && stroke.samples.length > 0) {
        strokesRef.current.push(stroke);
        setHasStrokes(true);
      }

      onEnd?.();
    },
    [onEnd, addSamples]
  );

  const handlePointerCancel = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (activePointerIdRef.current !== e.pointerId) return;

      activePointerIdRef.current = null;
      // El trazo cancelado (p. ej. el sistema tomó el gesto) no cuenta como firma
      sampleCountRef.current -= currentStrokeRef.current?.samples.length ?? 0;
      currentStrokeRef.current = null;
      lastPointRef.current = null;

      const canvas = canvasRef.current;
      if (canvas) {
        canvas.releasePointerCapture(e.pointerId);
      }
      if (ctxRef.current) redrawAllStrokes(ctxRef.current);
    },
    [redrawAllStrokes]
  );

  const clearCanvas = useCallback(() => {
    strokesRef.current = [];
    currentStrokeRef.current = null;
    originRef.current = null;
    sampleCountRef.current = 0;
    truncatedRef.current = false;
    penSeenRef.current = false;
    lastPointRef.current = null;
    setHasStrokes(false);

    const canvas = canvasRef.current;
    const ctx = ctxRef.current;
    if (canvas && ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, []);

  const toDataURL = useCallback((type = 'image/png') => {
    return canvasRef.current?.toDataURL(type) ?? '';
  }, []);

  /**
   * Si el campo está vacío, leído de la referencia y no del estado de React: `onEnd` se llama al soltar el
   * trazo, antes del nuevo render, y con el estado el último campo firmado contaba como vacío (Fase 0).
   */
  const isEmpty = useCallback(() => strokesRef.current.length === 0, []);

  /** Captura biométrica completa del campo, o null si no hay trazos. */
  const getBiometricCapture = useCallback((): FieldCapture | null => {
    if (strokesRef.current.length === 0 || originRef.current === null) return null;
    const rect = canvasRef.current?.getBoundingClientRect();
    return buildFieldCapture(
      strokesRef.current,
      originRef.current,
      { width: rect?.width ?? 0, height: rect?.height ?? 0 },
      truncatedRef.current
    );
  }, []);

  return {
    canvasRef,
    hasStrokes,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handlePointerCancel,
    clearCanvas,
    isEmpty,
    toDataURL,
    getBiometricCapture
  };
}
