import { useEffect, useRef, useState } from 'react';
import { Document as PdfDocument, Page } from 'react-pdf';
import { ChevronLeft, ChevronRight, HandHelping, Lock, Minus, Plus, Undo2, Volume2, VolumeX, X } from 'lucide-react';
import { SIGNER_ROLE_LABEL, type DocSignerRole } from '../signers';
import type { SignerTexts } from '../i18n';

/**
 * B3 · Pantallas del traspaso de la tablet. Ocupan toda la pantalla (por encima de la cabecera y la
 * bandeja de la aplicación): mientras la tablet no está en manos del profesional no hay forma de salir.
 */

const screenClass = 'fixed inset-0 z-[95] flex items-center justify-center p-6 bg-surface-bg dark:bg-surface-dark';

interface HandoverScreenProps {
  role: DocSignerRole;
  signerName: string | null;
  documentName: string;
  requireFullRead: boolean;
  onBegin: () => void;
  onCancel: () => void;
}

/** «Entregue la tablet a…»: el profesional comprueba persona y documento antes de soltar la tablet (R11 de la EIPD). */
export function HandoverScreen({ role, signerName, documentName, requireFullRead, onBegin, onCancel }: HandoverScreenProps) {
  return (
    <div className={screenClass} role="dialog" aria-modal="true" aria-labelledby="handover-title">
      <div className="max-w-md w-full text-center space-y-5">
        <div className="w-16 h-16 mx-auto rounded-full bg-brand-500/10 text-brand-500 flex items-center justify-center"><HandHelping size={32}/></div>
        <div>
          <p className="text-sm text-text-secondary dark:text-text-neutral">Entregue la tablet a</p>
          <h2 id="handover-title" className="text-2xl font-bold text-ink dark:text-white mt-1">{signerName || SIGNER_ROLE_LABEL[role]}</h2>
          <p className="text-sm text-text-secondary dark:text-text-neutral">{SIGNER_ROLE_LABEL[role]}</p>
        </div>
        <div className="text-left text-sm rounded-xl border border-hairline dark:border-hairline/30 p-4 space-y-2 bg-surface-card dark:bg-surface-dark-elevated">
          <p className="text-text-secondary dark:text-text-neutral">Antes de entregarla, compruebe que este documento es de esta persona:</p>
          <p className="font-semibold text-ink dark:text-white break-all">{documentName}</p>
          <p className="text-text-secondary dark:text-text-neutral">
            La tablet quedará bloqueada en este documento: solo podrá {requireFullRead ? 'leerlo entero y después firmar' : 'leerlo y firmar'} en sus recuadros. Para recuperarla necesitará su PIN.
          </p>
        </div>
        <div className="flex gap-3 justify-center">
          <button onClick={onCancel} className="px-5 py-3 rounded-xl text-sm font-medium border border-hairline dark:border-hairline/30 text-text-secondary dark:text-text-muted">Cancelar</button>
          <button id="btn-begin-handoff" onClick={onBegin} className="px-5 py-3 rounded-xl text-sm font-semibold bg-brand-500 text-white">Ya la tiene: empezar</button>
        </div>
      </div>
    </div>
  );
}

/** El firmante ha terminado: debe devolver la tablet. Solo el profesional, con su PIN, la desbloquea. */
export function ReturnScreen({ role, onUnlock, texts }: { role: DocSignerRole; onUnlock: () => void; texts: SignerTexts }) {
  return (
    <div className={screenClass} role="dialog" aria-modal="true" aria-labelledby="return-title">
      <div className="max-w-md w-full text-center space-y-5">
        <div className="w-16 h-16 mx-auto rounded-full bg-emerald-500/10 text-emerald-600 flex items-center justify-center"><Undo2 size={32}/></div>
        <h2 id="return-title" className="text-2xl font-bold text-ink dark:text-white">{texts.thanks}</h2>
        <p className="text-lg text-text-secondary dark:text-text-neutral">{texts.handBack}</p>
        <p className="text-xs text-text-neutral">{texts.signatureSaved(texts.roles[role])}</p>
        {/* Este botón es para el profesional: va en castellano */}
        <button id="btn-unlock-handoff" onClick={onUnlock} className="inline-flex items-center gap-2 px-5 py-3 rounded-xl text-sm font-semibold border border-brand-500/40 text-brand-600 dark:text-brand-400">
          <Lock size={16}/> Soy el profesional: desbloquear
        </button>
      </div>
    </div>
  );
}

const ZOOMS = [1.5, 2, 3];

interface MagnifierProps {
  file: Blob;
  page: number;
  numPages: number;
  onPage: (page: number) => void;
  speaking: boolean;
  onToggleSpeech: () => void;
  speechAvailable: boolean;
  onClose: () => void;
  /** CFG-8: textos en el idioma del firmante (en castellano si la abre el profesional). */
  texts: SignerTexts;
}

/** Vista ampliada para leer (baja visión): otra representación de la página, sin los lienzos de firma. */
export function Magnifier({ file, page, numPages, onPage, speaking, onToggleSpeech, speechAvailable, onClose, texts }: MagnifierProps) {
  const [zoomIndex, setZoomIndex] = useState(1);
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(el);
    setWidth(el.clientWidth);
    return () => observer.disconnect();
  }, []);

  const pageWidth = Math.max(width - 32, 200) * ZOOMS[zoomIndex] / 1.5;

  return (
    <div className="fixed inset-0 z-[96] flex flex-col bg-surface-strong dark:bg-surface-dark" role="dialog" aria-modal="true" aria-label={texts.magnifierLabel}>
      <div className="flex items-center gap-2 px-4 py-3 border-b bg-surface-card dark:bg-surface-dark-elevated" style={{ borderColor: 'var(--surface-border)' }}>
        <button onClick={() => setZoomIndex(i => Math.max(0, i - 1))} disabled={zoomIndex === 0} aria-label={texts.zoomOut} className="w-11 h-11 rounded-lg border border-hairline flex items-center justify-center disabled:opacity-40"><Minus size={20}/></button>
        <span className="text-sm font-semibold w-14 text-center">{Math.round(ZOOMS[zoomIndex] * 100)} %</span>
        <button onClick={() => setZoomIndex(i => Math.min(ZOOMS.length - 1, i + 1))} disabled={zoomIndex === ZOOMS.length - 1} aria-label={texts.zoomIn} className="w-11 h-11 rounded-lg border border-hairline flex items-center justify-center disabled:opacity-40"><Plus size={20}/></button>
        {speechAvailable && (
          <button onClick={onToggleSpeech} className="ml-2 inline-flex items-center gap-2 px-3 h-11 rounded-lg border border-hairline text-sm font-medium">
            {speaking ? <><VolumeX size={18}/>{texts.stop}</> : <><Volume2 size={18}/>{texts.readAloud}</>}
          </button>
        )}
        <button onClick={onClose} className="ml-auto inline-flex items-center gap-2 px-4 h-11 rounded-lg bg-brand-500 text-white text-sm font-semibold"><X size={18}/>{texts.back}</button>
      </div>
      <div ref={boxRef} className="flex-1 overflow-auto p-4">
        <PdfDocument file={file} loading={<p className="text-center mt-10 text-sm">{texts.loading}</p>}>
          <Page pageNumber={page} width={pageWidth} renderTextLayer={false} renderAnnotationLayer={false} className="mx-auto bg-white"/>
        </PdfDocument>
      </div>
      {numPages > 1 && (
        <div className="flex items-center justify-center gap-4 py-3 border-t bg-surface-card dark:bg-surface-dark-elevated" style={{ borderColor: 'var(--surface-border)' }}>
          <button onClick={() => onPage(Math.max(1, page - 1))} disabled={page === 1} aria-label={texts.previousPage} className="w-12 h-12 rounded-full border border-hairline flex items-center justify-center disabled:opacity-40"><ChevronLeft size={22}/></button>
          <span className="text-base font-medium">{texts.pageOf(page, numPages)}</span>
          <button onClick={() => onPage(Math.min(numPages, page + 1))} disabled={page === numPages} aria-label={texts.nextPage} className="w-12 h-12 rounded-full border border-hairline flex items-center justify-center disabled:opacity-40"><ChevronRight size={22}/></button>
        </div>
      )}
    </div>
  );
}
