/**
 * Avisos no bloqueantes (L2): sustituyen a `alert()`, que congela la tablet hasta que alguien pulsa Aceptar.
 * Cualquier módulo llama a `notify.error(...)`; el componente <Toaster /> (montado en main.tsx) los muestra.
 */
export type NoticeKind = 'error' | 'info' | 'success';

export interface Notice {
  id: number;
  kind: NoticeKind;
  message: string;
}

type Listener = (notices: Notice[]) => void;

const DURATION_MS = 5000;
let notices: Notice[] = [];
let nextId = 1;
const listeners = new Set<Listener>();

const publish = () => listeners.forEach(l => l(notices));

export function dismissNotice(id: number) {
  notices = notices.filter(n => n.id !== id);
  publish();
}

function push(kind: NoticeKind, message: string) {
  // El mismo aviso repetido (p. ej. varios fallos de red seguidos) no se apila
  if (notices.some(n => n.kind === kind && n.message === message)) return;
  const id = nextId++;
  notices = [...notices, { id, kind, message }].slice(-4);
  publish();
  setTimeout(() => dismissNotice(id), DURATION_MS);
}

export function subscribeNotices(listener: Listener): () => void {
  listeners.add(listener);
  listener(notices);
  return () => { listeners.delete(listener); };
}

export const notify = {
  error: (message: string) => push('error', message),
  info: (message: string) => push('info', message),
  success: (message: string) => push('success', message),
};
