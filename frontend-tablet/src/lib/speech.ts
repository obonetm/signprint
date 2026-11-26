/**
 * Lectura en voz alta con la Web Speech API del navegador (plan de evolución, B3).
 * Sin servicios externos: la síntesis la hace el propio dispositivo. Chrome corta los textos largos,
 * así que se lee por fragmentos de frases.
 */

export const isSpeechSupported = (): boolean =>
  typeof window !== 'undefined' && 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance === 'function';

const MAX_CHUNK = 220;

/** Divide el texto en fragmentos cortos, sin partir frases si se puede. */
export function speechChunks(text: string, max = MAX_CHUNK): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const sentences = clean.match(/[^.!?;:]+[.!?;:]*\s*/g) ?? [clean];
  const chunks: string[] = [];
  let current = '';
  for (const raw of sentences) {
    let s = raw.trim();
    while (s.length > max) {
      const cut = s.lastIndexOf(' ', max) > max / 2 ? s.lastIndexOf(' ', max) : max;
      if (current) { chunks.push(current); current = ''; }
      chunks.push(s.slice(0, cut).trim());
      s = s.slice(cut).trim();
    }
    if (!s) continue;
    if ((current + ' ' + s).trim().length > max) {
      chunks.push(current);
      current = s;
    } else {
      current = (current + ' ' + s).trim();
    }
  }
  if (current) chunks.push(current);
  return chunks.filter(Boolean);
}

/** Lee el texto; devuelve una función para detenerlo. `onEnd` se llama al terminar o al detener. */
export function speak(text: string, onEnd: () => void, lang = 'es-ES'): () => void {
  if (!isSpeechSupported()) { onEnd(); return () => {}; }
  const synth = window.speechSynthesis;
  synth.cancel();
  const chunks = speechChunks(text);
  if (chunks.length === 0) { onEnd(); return () => {}; }
  let stopped = false;
  const voice = synth.getVoices().find(v => v.lang?.toLowerCase().startsWith(lang.slice(0, 2).toLowerCase()));
  chunks.forEach((chunk, i) => {
    const u = new SpeechSynthesisUtterance(chunk);
    u.lang = lang;
    u.rate = 0.95;
    if (voice) u.voice = voice;
    if (i === chunks.length - 1) u.onend = () => { if (!stopped) onEnd(); };
    u.onerror = () => { if (!stopped) { stopped = true; onEnd(); } };
    synth.speak(u);
  });
  return () => {
    if (stopped) return;
    stopped = true;
    synth.cancel();
    onEnd();
  };
}
