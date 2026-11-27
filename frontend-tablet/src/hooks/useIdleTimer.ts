import { useState, useEffect, useCallback, useRef } from 'react';

interface UseIdleTimerProps {
  timeoutSeconds: number;
  warningSeconds: number;
  onTimeout: () => void;
}

export function useIdleTimer({ timeoutSeconds, warningSeconds, onTimeout }: UseIdleTimerProps) {
  const [isWarning, setIsWarning] = useState(false);
  const [remainingWarningTime, setRemainingWarningTime] = useState(warningSeconds);
  
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const warningTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const warningIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // El último onTimeout se guarda en un ref: si fuera dependencia de resetTimer, cada render del componente
  // (incluido el que provoca el propio aviso) reiniciaría la cuenta y el tiempo de inactividad nunca vencería
  const onTimeoutRef = useRef(onTimeout);
  useEffect(() => { onTimeoutRef.current = onTimeout; }, [onTimeout]);

  const resetTimer = useCallback(() => {
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    if (warningTimerRef.current) clearTimeout(warningTimerRef.current);
    if (warningIntervalRef.current) clearInterval(warningIntervalRef.current);

    setIsWarning(false);
    setRemainingWarningTime(warningSeconds);

    // Setup main idle timer
    idleTimerRef.current = setTimeout(() => {
      setIsWarning(true);
      
      // Start countdown interval for UI
      warningIntervalRef.current = setInterval(() => {
        setRemainingWarningTime(prev => {
          if (prev <= 1) {
            if (warningIntervalRef.current) clearInterval(warningIntervalRef.current);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);

      // Setup warning timer that triggers final timeout
      warningTimerRef.current = setTimeout(() => {
        if (warningIntervalRef.current) clearInterval(warningIntervalRef.current);
        onTimeoutRef.current();
      }, warningSeconds * 1000);

    }, timeoutSeconds * 1000);
  }, [timeoutSeconds, warningSeconds]);

  useEffect(() => {
    // Events to listen for user activity
    const events = ['mousedown', 'mousemove', 'keypress', 'scroll', 'touchstart', 'touchmove'];
    
    const handleActivity = () => {
      // If we are already in warning mode, any activity resets everything
      resetTimer();
    };

    events.forEach(event => {
      window.addEventListener(event, handleActivity, { passive: true });
    });

    // Initial setup
    resetTimer();

    return () => {
      events.forEach(event => {
        window.removeEventListener(event, handleActivity);
      });
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      if (warningTimerRef.current) clearTimeout(warningTimerRef.current);
      if (warningIntervalRef.current) clearInterval(warningIntervalRef.current);
    };
  }, [resetTimer]);

  return {
    isWarning,
    remainingWarningTime,
    resetTimer
  };
}
