import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { ConflictMutation } from '../../lib/db';

interface SyncConflictBannerProps {
  conflicts: ConflictMutation[];
  onDismiss: () => Promise<void>;
}

/**
 * ROB-7: firmas guardadas sin conexión que el servidor rechazó al enviarlas (p. ej. el documento ya no estaba
 * reservado para esta tablet). Antes se apartaban sin avisar: el profesional creía que estaban firmadas.
 * Hay que volver a firmar esos documentos desde la bandeja.
 */
export function SyncConflictBanner({ conflicts, onDismiss }: SyncConflictBannerProps) {
  const [open, setOpen] = useState(false);
  if (conflicts.length === 0) return null;

  return (
    <div role="alert" className="bg-red-600 text-white px-4 py-2 text-sm z-40">
      <div className="flex items-center justify-center gap-2 font-semibold">
        <AlertTriangle size={16} className="shrink-0" />
        <span>
          {conflicts.length === 1 ? '1 firma guardada sin conexión no se pudo enviar' : `${conflicts.length} firmas guardadas sin conexión no se pudieron enviar`}
          : hay que volver a firmar {conflicts.length === 1 ? 'ese documento' : 'esos documentos'}.
        </span>
        <button onClick={() => setOpen(o => !o)} className="underline ml-2">{open ? 'Ocultar' : 'Ver detalle'}</button>
        <button onClick={() => void onDismiss()} className="ml-2 rounded bg-white/20 hover:bg-white/30 px-2 py-0.5">Entendido</button>
      </div>
      {open && (
        <ul className="mt-2 max-w-3xl mx-auto space-y-1 font-normal">
          {conflicts.map(c => (
            <li key={c.localId ?? `${c.documentId}-${c.conflictAt}`}>
              Documento {c.documentId.slice(0, 8)}… · {new Date(c.conflictAt).toLocaleString('es-ES')}: {c.error}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
