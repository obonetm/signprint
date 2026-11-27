import { useCallback, useEffect, useRef, useState } from 'react';
import { isSpeechSupported, speak } from '../../../lib/speech';

interface UseReadAloudParams {
  currentPage: number;
  /** Quién tiene la tablet: al cambiar, se deja de leer. */
  modeKind: string;
  pageText: (page: number) => Promise<string>;
  /** B3: deja constancia en el turno del firmante de que ha usado la lectura en voz alta. */
  onRead: () => void;
  /** CFG-8: idioma de la voz (el del firmante) y texto del aviso sin texto legible. */
  speechLang: string;
  noReadableText: string;
}

/** B3 · Lectura en voz alta de la página que se muestra. */
export function useReadAloud({ currentPage, modeKind, pageText, onRead, speechLang, noReadableText }: UseReadAloudParams) {
  const [speaking, setSpeaking] = useState(false);
  const [speechInfo, setSpeechInfo] = useState('');
  const stopSpeechRef = useRef<(() => void) | null>(null);
  const speechAvailable = isSpeechSupported();

  const stopSpeech = useCallback(() => {
    stopSpeechRef.current?.();
    stopSpeechRef.current = null;
  }, []);

  // Al cambiar de página, de quién tiene la tablet o cerrar, se deja de leer
  useEffect(() => stopSpeech, [currentPage, modeKind, stopSpeech]);

  const toggleSpeech = useCallback(async () => {
    if (speaking) { stopSpeech(); return; }
    setSpeechInfo('');
    const text = await pageText(currentPage).catch(() => '');
    if (!text.trim()) {
      setSpeechInfo(noReadableText);
      return;
    }
    onRead();
    setSpeaking(true);
    stopSpeechRef.current = speak(text, () => setSpeaking(false), speechLang);
  }, [speaking, stopSpeech, pageText, currentPage, onRead, speechLang, noReadableText]);

  return { speaking, speechInfo, speechAvailable, toggleSpeech };
}
