import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { dismissNotice, subscribeNotices, type Notice } from '../../lib/notify';

const STYLES: Record<Notice['kind'], { box: string; Icon: typeof Info }> = {
  error: { box: 'border-status-error/30 text-status-error', Icon: AlertCircle },
  info: { box: 'border-hairline text-text-primary dark:text-white', Icon: Info },
  success: { box: 'border-green-500/30 text-green-600 dark:text-green-400', Icon: CheckCircle2 },
};

/** Muestra los avisos de `notify` abajo en el centro, sin bloquear la pantalla. */
export function Toaster() {
  const [notices, setNotices] = useState<Notice[]>([]);
  useEffect(() => subscribeNotices(setNotices), []);

  if (notices.length === 0) return null;
  return (
    <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[200] flex flex-col gap-2 w-[min(92vw,420px)] pointer-events-none" aria-live="polite">
      {notices.map(n => {
        const { box, Icon } = STYLES[n.kind];
        return (
          <div key={n.id} role={n.kind === 'error' ? 'alert' : 'status'}
            className={`pointer-events-auto flex items-start gap-3 px-4 py-3 rounded-lg border bg-surface-card dark:bg-surface-dark-elevated shadow-lg animate-[slideUp_0.2s_ease-out] ${box}`}>
            <Icon size={18} className="shrink-0 mt-0.5" />
            <p className="flex-1 text-sm leading-snug">{n.message}</p>
            <button onClick={() => dismissNotice(n.id)} aria-label="Cerrar aviso" className="shrink-0 text-text-neutral hover:text-text-primary">
              <X size={16} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
