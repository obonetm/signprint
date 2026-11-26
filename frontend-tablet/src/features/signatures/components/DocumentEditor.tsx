import { useRef, useState, useEffect } from 'react';
import { Document as PdfDocument, Page, pdfjs } from 'react-pdf';
import BiometricSignaturePad from './BiometricSignaturePad';
import { PostSignActions } from './PostSignActions';
import {
  RotateCcw,
  CheckCircle2,
  X,
  PenLine,
  Loader2,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ShieldCheck,
} from 'lucide-react';
import type { Document } from '../../../types/index';
import { useDocumentEditorPdf } from '../hooks/useDocumentEditorPdf';
import { useDocumentEditor } from '../hooks/useDocumentEditor';
import { DocumentOverlayLayer } from './DocumentOverlayLayer';
import { JUSTIFICATION_MAX, JUSTIFICATION_MIN, LEVEL_HINT } from '../biometrics/evidence';
import { SignerIdentityDialog } from './SignerIdentityDialog';

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.mjs',
  import.meta.url,
).toString();

interface DocumentEditorProps {
  document: Document;
  onClose: () => void;
}

export function DocumentEditor({ document, onClose }: DocumentEditorProps) {
  const {
    numPages,
    currentPage,
    pdfError,
    pdfBlob,
    onDocumentLoadSuccess,
    onDocumentLoadError,
    nextPage,
    prevPage,
  } = useDocumentEditorPdf(document);

  const {
    templateElements,
    hasTemplate,
    fieldValues,
    setFieldValues,
    sigCanvasRefs,
    hasSigned,
    submitState,
    isSubmitting,
    displayError,
    isWarning,
    remainingWarningTime,
    handleClearSignature,
    handleSignEnd,
    handleConfirm,
    justificationRequest,
    cancelJustification,
    identityRequest,
    cancelIdentity,
    confirmIdentities,
    signerIdentities,
    privacyNotice
  } = useDocumentEditor(document, onClose, pdfBlob);
  const [noticeExpanded, setNoticeExpanded] = useState(false);
  const [justification, setJustification] = useState('');
  const justificationLength = justification.trim().length;
  const justificationValid = justificationLength >= JUSTIFICATION_MIN && justificationLength <= JUSTIFICATION_MAX;

  const pdfContainerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState<number>(0);

  useEffect(() => {
    const container = pdfContainerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(([entry]) => {
      setContainerWidth(entry.contentRect.width);
    });
    observer.observe(container);
    setContainerWidth(container.clientWidth);
    return () => observer.disconnect();
  }, []);

  if (submitState === 'success') {
    return <PostSignActions documentId={document.id} onClose={onClose} />;
  }

  return (
    <div className="relative flex flex-col h-full bg-surface-strong dark:bg-surface-dark overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 shrink-0 border-b" style={{ backgroundColor: 'var(--surface-card)', borderColor: 'var(--surface-border)' }}>
        <div className="flex items-center gap-2 min-w-0">
          <PenLine size={16} className="text-brand-500 shrink-0"/>
          <div className="min-w-0">
            <p className="text-sm font-semibold truncate text-ink dark:text-white">{document.filename}</p>
            <p className="text-xs text-text-secondary dark:text-text-neutral">{document.originPc} · {hasTemplate ? 'Plantilla detectada' : 'Firma requerida'}</p>
          </div>
        </div>
        <button
          id="editor-close" onClick={onClose} disabled={isSubmitting} aria-label="Cerrar editor sin firmar"
          className="flex items-center justify-center w-8 h-8 rounded-lg text-text-neutral hover:bg-surface-strong dark:hover:bg-surface-dark-elevated transition-colors disabled:opacity-50"
        >
          <X size={18} />
        </button>
      </div>

      {/* F7: información al interesado (RGPD art. 13), antes de firmar */}
      {privacyNotice && (
        <div id="privacy-notice" role="note" aria-label="Información sobre protección de datos" className="flex items-start gap-2 px-4 py-2 shrink-0 border-b text-xs bg-brand-500/5 text-text-secondary dark:text-text-muted" style={{ borderColor: 'var(--surface-border)' }}>
          <ShieldCheck size={14} className="text-brand-500 shrink-0 mt-0.5"/>
          <p id="privacy-notice-text" className={`flex-1 whitespace-pre-line ${noticeExpanded ? 'max-h-48 overflow-y-auto' : 'line-clamp-2'}`}>{privacyNotice}</p>
          <button
            onClick={() => setNoticeExpanded(v => !v)}
            className="shrink-0 font-semibold text-brand-500 hover:underline"
            aria-expanded={noticeExpanded}
            aria-controls="privacy-notice-text"
          >
            {noticeExpanded ? 'Ver menos' : 'Leer todo'}
          </button>
        </div>
      )}

      <div ref={pdfContainerRef} className="relative flex-1 overflow-y-auto overflow-x-hidden flex flex-col items-center py-4">
        {!pdfError ? (
          pdfBlob ? (
            <PdfDocument
              file={pdfBlob}
              onLoadSuccess={onDocumentLoadSuccess}
              onLoadError={onDocumentLoadError}
              loading={<div className="flex flex-col items-center gap-3 mt-16"><Loader2 size={32} className="text-blue-400 animate-spin"/><p className="text-sm text-text-secondary dark:text-text-neutral">Procesando PDF…</p></div>}
            >
              <div className="relative rounded-lg overflow-hidden bg-white mx-auto">
                <Page
                  pageNumber={currentPage}
                  width={containerWidth > 0 ? Math.min(containerWidth - 32, 600) : undefined}
                  renderTextLayer={false}
                  renderAnnotationLayer={false}
                  className="bg-white"
                />
                {hasTemplate && (
                  <DocumentOverlayLayer
                    templateElements={templateElements}
                    currentPage={currentPage}
                    containerWidth={containerWidth}
                    fieldValues={fieldValues}
                    setFieldValues={setFieldValues}
                    sigCanvasRefs={sigCanvasRefs}
                    handleSignEnd={handleSignEnd}
                  />
                )}
              </div>
            </PdfDocument>
          ) : (
            <div className="flex flex-col items-center gap-3 mt-16">
              <Loader2 size={32} className="text-blue-400 animate-spin"/>
              <p className="text-sm text-text-secondary dark:text-text-neutral">Descargando documento del servidor…</p>
            </div>
          )
        ) : (
          <div className="flex flex-col items-center gap-3 mt-20 p-6 text-center">
            <div className="w-14 h-14 rounded-xl bg-amber-50 dark:bg-amber-900/20 flex items-center justify-center"><AlertTriangle size={24} className="text-amber-400"/></div>
            <p className="text-sm font-semibold text-text-primary dark:text-white">No se pudo cargar el PDF</p>
            <p className="text-xs text-text-secondary dark:text-text-neutral max-w-xs">Verifica que el archivo esté disponible en el servidor.</p>
          </div>
        )}

        {numPages > 1 && (
          <div className="flex items-center gap-3 mt-4 mb-2">
            <button onClick={prevPage} disabled={currentPage === 1} className="flex items-center justify-center w-8 h-8 rounded-full bg-white dark:bg-surface-dark-elevated border border-hairline dark:border-hairline/30 disabled:opacity-40 hover:bg-surface-soft dark:hover:bg-surface-dark transition-colors"><ChevronLeft size={16} className="text-text-secondary dark:text-text-muted"/></button>
            <span className="text-xs font-medium text-text-secondary dark:text-text-neutral select-none bg-white dark:bg-surface-dark-elevated px-3 py-1.5 rounded-full border border-hairline dark:border-hairline/30">Pág. {currentPage} de {numPages}</span>
            <button onClick={nextPage} disabled={currentPage === numPages} className="flex items-center justify-center w-8 h-8 rounded-full bg-white dark:bg-surface-dark-elevated border border-hairline dark:border-hairline/30 disabled:opacity-40 hover:bg-surface-soft dark:hover:bg-surface-dark transition-colors"><ChevronRight size={16} className="text-text-secondary dark:text-text-muted"/></button>
          </div>
        )}

        {!hasTemplate && (
          <div
            id="signature-zone"
            className={[
              'relative w-full mt-6 mb-8 mx-4 rounded-xl overflow-hidden',
              'border-2 border-dashed',
              hasSigned ? 'border-blue-400/60 dark:border-blue-500/60' : 'border-hairline/70 dark:border-hairline/50/50',
              'bg-white/70 dark:bg-surface-dark-elevated/60 shadow-black/5',
            ].join(' ')}
            style={{ maxWidth: Math.min(containerWidth - 32, 680) }}
          >
            <div className="flex items-center gap-2 px-4 pt-3 pb-2">
              <PenLine size={13} className="text-blue-400"/>
              <p className="text-xs font-semibold text-text-secondary dark:text-text-muted">Área de firma del paciente (Sin Plantilla)</p>
              {hasSigned && <span className="ml-auto text-[10px] font-medium text-emerald-500 bg-emerald-50 dark:bg-emerald-900/30 px-2 py-0.5 rounded-full">Firmado</span>}
            </div>
            <BiometricSignaturePad
              ref={(ref) => { sigCanvasRefs.current['fallback'] = ref; }}
              onEnd={handleSignEnd}
              penColor="#1e3a8a"
              className="w-full"
              style={{ height: 200 }}
              canvasProps={{ id: 'signature-canvas', 'aria-label': 'Canvas para la firma del paciente' }}
            />
            {!hasSigned && (
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none mt-8">
                <p className="text-sm text-text-muted dark:text-text-secondary select-none">✍️ &nbsp;Firma aquí</p>
              </div>
            )}
            <div className="mx-4 mb-4 border-t border-hairline/50 dark:border-hairline/50/50"/>
          </div>
        )}

        <div className="h-28 shrink-0"/>
      </div>

      <div className="absolute bottom-0 left-0 right-0 px-4 pb-5 pointer-events-none">
        <div className="pointer-events-auto flex items-center justify-between gap-3 p-3 rounded-xl bg-white/85 dark:bg-surface-dark/85 border border-white/50 dark:border-hairline/30/60 shadow-black/15">
          {displayError && (
            <div className="flex items-center gap-2 mr-auto min-w-0">
              <AlertTriangle size={14} className="text-red-400 shrink-0"/>
              <p className="text-xs text-red-500 dark:text-red-400 truncate">{displayError}</p>
            </div>
          )}

          {submitState === 'idle' && !hasSigned && !displayError && (
            <p className="text-xs text-text-neutral dark:text-text-secondary mr-auto">{hasTemplate ? 'Firma los campos requeridos para continuar' : 'Firma en el recuadro para continuar'}</p>
          )}

          <button
            id="btn-clear-signature" onClick={handleClearSignature} disabled={isSubmitting || !hasSigned} aria-label="Limpiar firmas"
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium transition-all duration-150 border border-hairline dark:border-hairline/30 bg-white dark:bg-surface-dark-elevated text-text-secondary dark:text-text-muted hover:bg-surface-soft dark:hover:bg-surface-dark disabled:opacity-40 disabled:pointer-events-none"
          >
            <RotateCcw size={14} /> Limpiar firmas
          </button>

          <button
            id="btn-confirm-sign" onClick={() => { void handleConfirm(); }} disabled={isSubmitting || !hasSigned} aria-label="Confirmar firma y enviar documento"
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold transition-all duration-150 bg-gradient-to-r bg-brand-500 text-white hover:from-blue-600 hover:to-indigo-600 disabled:opacity-50 disabled:pointer-events-none"
          >
            {isSubmitting ? <><Loader2 size={14} className="animate-spin"/>Enviando…</> : <><CheckCircle2 size={14} />Confirmar</>}
          </button>
        </div>
      </div>

      {isSubmitting && (
        <div className="absolute inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-white/60 dark:bg-surface-dark/70" aria-live="assertive" aria-label="Enviando firma al servidor">
          <div className="relative flex items-center justify-center w-16 h-16"><Loader2 size={40} className="text-blue-400 animate-spin"/><span className="absolute w-8 h-8 rounded-full bg-brand-500/10 dark:bg-brand-500/10"/></div>
          <p className="text-sm font-medium text-text-secondary dark:text-text-muted">Registrando campos…</p>
        </div>
      )}

      {identityRequest && !isSubmitting && (
        <SignerIdentityDialog
          slots={identityRequest}
          initial={signerIdentities}
          extractedMetadata={document.extractedMetadata}
          onConfirm={confirmIdentities}
          onCancel={cancelIdentity}
        />
      )}

      {justificationRequest && !isSubmitting && (
        <div className="fixed inset-0 z-[90] bg-black/60 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="evidence-justification-title">
          <div className="bg-white dark:bg-surface-dark-elevated rounded-xl p-6 max-w-md w-full">
            <div className="flex items-center gap-2 mb-3">
              <AlertTriangle size={20} className="text-amber-500 shrink-0"/>
              <h3 id="evidence-justification-title" className="text-lg font-bold text-ink dark:text-white">Firma por debajo del nivel exigido</h3>
            </div>
            <ul className="text-sm text-text-secondary dark:text-text-neutral mb-3 list-disc pl-5 space-y-1">
              {justificationRequest.map(s => (
                <li key={s.field}>
                  Firma {s.field}: capturada como <strong>{s.level ?? 'sin datos biométricos'}</strong>; la plantilla pide <strong>{s.required}</strong> ({LEVEL_HINT[s.required]}).
                </li>
              ))}
            </ul>
            <p className="text-xs text-text-secondary dark:text-text-neutral mb-2">
              Puede borrar y volver a firmar con lápiz, o continuar indicando el motivo. Quedará en el registro de auditoría a su nombre.
            </p>
            <textarea
              id="evidence-justification"
              value={justification}
              onChange={e => setJustification(e.target.value)}
              maxLength={JUSTIFICATION_MAX}
              rows={3}
              placeholder="Ej.: no hay lápiz disponible en la planta; el paciente no puede sujetar el lápiz"
              className="w-full p-2.5 bg-surface-soft dark:bg-surface-dark border border-hairline dark:border-hairline/30 rounded-lg text-sm text-ink dark:text-white outline-none focus:ring-2 focus:ring-blue-500"
            />
            <p className="text-[10px] text-text-neutral mt-1">{justificationLength}/{JUSTIFICATION_MAX} · mínimo {JUSTIFICATION_MIN} caracteres</p>
            <div className="flex justify-end gap-2 mt-4">
              <button
                onClick={() => { cancelJustification(); setJustification(''); }}
                className="px-4 py-2 rounded-lg text-sm font-medium border border-hairline dark:border-hairline/30 text-text-secondary dark:text-text-muted"
              >
                Volver a firmar
              </button>
              <button
                id="btn-confirm-justification"
                disabled={!justificationValid}
                onClick={() => { void handleConfirm({ justification: justification.trim() }); }}
                className="px-4 py-2 rounded-lg text-sm font-semibold bg-brand-500 text-white disabled:opacity-50"
              >
                Firmar con justificación
              </button>
            </div>
          </div>
        </div>
      )}

      {isWarning && (
        <div className="fixed inset-0 z-[100] bg-black/60 flex items-center justify-center p-4 animate-[fadeIn_0.2s_ease-out]">
          <div className="bg-white dark:bg-surface-dark-elevated rounded-xl p-8 max-w-sm w-full text-center transform animate-[slideUp_0.3s_ease-out]">
            <div className="w-20 h-20 bg-orange-100 dark:bg-orange-900/30 text-orange-500 rounded-full flex items-center justify-center mx-auto mb-6"><AlertTriangle className="w-10 h-10 animate-pulse"/></div>
            <h3 className="text-2xl font-bold text-ink dark:text-white mb-2">¿Sigues ahí?</h3>
            <p className="text-text-secondary dark:text-text-neutral mb-6 text-lg">La sesión se cerrará por inactividad en <strong className="text-orange-500">{remainingWarningTime}</strong> segundos.</p>
            <p className="text-sm text-text-neutral">Toca la pantalla para continuar.</p>
          </div>
        </div>
      )}
    </div>
  );
}
