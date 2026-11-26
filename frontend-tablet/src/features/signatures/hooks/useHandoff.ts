import { useCallback, useEffect, useState } from 'react';
import {
  hasReadAll, markPageSeen, markTurn, startTurn,
  type EditorMode, type Turn,
} from '../handoff';
import type { DocSignerRole } from '../signers';

interface UseHandoffParams {
  numPages: number;
  currentPage: number;
  /** La plantilla exige recorrer todas las páginas antes de firmar. */
  requireFullRead: boolean;
}

/**
 * B3 · Estado del traspaso de la tablet: en manos de quién está y cómo va cada turno.
 * Las transiciones siguen el orden profesional → preparar (identificar) → entregar → firmante →
 * devolver → PIN → profesional.
 */
export function useHandoff({ numPages, currentPage, requireFullRead }: UseHandoffParams) {
  const [mode, setMode] = useState<EditorMode>({ kind: 'professional' });
  const [turns, setTurns] = useState<Turn[]>([]);

  // Las páginas que el firmante tiene en pantalla cuentan como vistas
  useEffect(() => {
    if (mode.kind === 'signer') setTurns(prev => markPageSeen(prev, mode.role, currentPage));
  }, [mode, currentPage]);

  const currentTurn = mode.kind === 'signer' ? turns.find(t => t.role === mode.role) : undefined;
  const readingDone = !requireFullRead || mode.kind !== 'signer' || hasReadAll(currentTurn, numPages);
  const pagesSeen = currentTurn ? new Set(currentTurn.pagesSeen).size : 0;

  const prepare = useCallback((role: DocSignerRole) => setMode({ kind: 'prepare', role }), []);
  const handover = useCallback((role: DocSignerRole) => setMode({ kind: 'handover', role }), []);
  const cancel = useCallback(() => setMode({ kind: 'professional' }), []);

  const begin = useCallback((role: DocSignerRole) => {
    setTurns(prev => startTurn(prev, role, new Date(), currentPage));
    setMode({ kind: 'signer', role });
  }, [currentPage]);

  const finish = useCallback(() => {
    if (mode.kind !== 'signer') return;
    setTurns(t => markTurn(t, mode.role, { endedAt: new Date().toISOString() }));
    setMode({ kind: 'return', role: mode.role });
  }, [mode]);

  const askUnlock = useCallback(() => setMode(prev => (prev.kind === 'return' ? { kind: 'unlock', role: prev.role } : prev)), []);
  const cancelUnlock = useCallback(() => setMode(prev => (prev.kind === 'unlock' ? { kind: 'return', role: prev.role } : prev)), []);
  const unlocked = useCallback(() => setMode({ kind: 'professional' }), []);

  const note = useCallback((patch: { readAloud?: boolean; magnified?: boolean }) => {
    if (mode.kind === 'signer') setTurns(t => markTurn(t, mode.role, patch));
  }, [mode]);

  /** Repetir el turno de un firmante: su registro se reinicia (la lectura cuenta de nuevo). */
  const resetTurn = useCallback((role: DocSignerRole) => setTurns(prev => prev.filter(t => t.role !== role)), []);

  return { mode, turns, readingDone, pagesSeen, prepare, handover, cancel, begin, finish, askUnlock, cancelUnlock, unlocked, note, resetTurn };
}
