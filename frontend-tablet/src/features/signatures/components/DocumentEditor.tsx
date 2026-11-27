import { useRef, useState, useEffect, useCallback } from 'react';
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
  ZoomIn,
  Volume2,
  VolumeX,
  HandHelping,
  Lock,
  BookOpen,
  Ban,
} from 'lucide-react';
import type { Document } from '../../../types/index';
import { useDocumentEditorPdf } from '../hooks/useDocumentEditorPdf';
import { useDocumentEditor } from '../hooks/useDocumentEditor';
import { DocumentOverlayLayer } from './DocumentOverlayLayer';
import { JUSTIFICATION_MAX, JUSTIFICATION_MIN, LEVEL_HINT } from '../biometrics/evidence';
import { SignerIdentityDialog } from './SignerIdentityDialog';
import { HandoverScreen, Magnifier, ReturnScreen } from './HandoffScreens';
import { RejectConsentDialog, VerbalReasonDialog } from './ConsentDialogs';
import { canReject } from '../consent';
import { LANG_NAME, roleLabel, SIGNER_LANGS, signerTexts, type SignerLang } from '../i18n';
import { PinVerification } from '../../../components/auth/PinVerification';
import { SIGNER_ROLE_LABEL } from '../signers';
import { pdfDisplayWidth } from '../geometry';
import { isSpeechSupported, speak } from '../../../lib/speech';

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.mjs',
  import.meta.url,
).toString();

interface DocumentEditorProps {
  document: Document;
  onClose: () => void;
}

const toolButton = 'inline-flex items-center gap-1.5 px-3 h-9 rounded-lg text-xs font-semibold border border-hairline dark:border-hairline/30 bg-white dark:bg-surface-dark-elevated text-text-secondary dark:text-text-muted hover:bg-surface-soft disabled:opacity-40';

export function DocumentEditor({ document, onClose }: DocumentEditorProps) {
  const {
    numPages,
    currentPage,
    setCurrentPage,
    pdfError,
    pdfBlob,
    onDocumentLoadSuccess,
    onDocumentLoadError,
    nextPage,
    prevPage,
    pageText,
  } = useDocumentEditorPdf(document);

  const {
    templateElements,
    hasTemplate,
    slots,
    handoffSlots,
    slotSigned,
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
    privacyNotice,
    handoff,
    locked,
    requireFullRead,
    isFieldEditable,
    fallbackEditable,
    startHandoff,
    redoHandoff,
    confirmPreparedIdentity,
    finishTurn,
    rejection,
    rejectConsent,
    withdrawRejection,
    registerVerbalRejection,
    cancelRejection,
    dismissReason,
    reasonRequest,
    confirmRejectionReason,
    canConfirm,
  } = useDocumentEditor(document, onClose, pdfBlob, { numPages, currentPage });
  const { mode } = handoff;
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

  // ── B3: lectura en voz alta y vista ampliada ──────────────────────
  const [speaking, setSpeaking] = useState(false);
  const [speechInfo, setSpeechInfo] = useState('');
  const stopSpeechRef = useRef<(() => void) | null>(null);
  const [magnifierOpen, setMagnifierOpen] = useState(false);
  const [rejectDialogOpen, setRejectDialogOpen] = useState(false);
  /** F4: idioma de las pantallas del firmante (el profesional las ve en castellano). */
  const [lang, setLang] = useState<SignerLang>('es');
  const speechAvailable = isSpeechSupported();

  const stopSpeech = useCallback(() => {
    stopSpeechRef.current?.();
    stopSpeechRef.current = null;
  }, []);

  // Al cambiar de página, de quién tiene la tablet o cerrar, se deja de leer
  useEffect(() => stopSpeech, [currentPage, mode.kind, stopSpeech]);

  const toggleSpeech = useCallback(async () => {
    if (speaking) { stopSpeech(); return; }
    setSpeechInfo('');
    const text = await pageText(currentPage).catch(() => '');
    if (!text.trim()) {
      setSpeechInfo('Esta página no tiene texto que se pueda leer en voz alta (probablemente es una imagen escaneada).');
      return;
    }
    handoff.note({ readAloud: true });
    setSpeaking(true);
    stopSpeechRef.current = speak(text, () => setSpeaking(false));
  }, [speaking, stopSpeech, pageText, currentPage, handoff]);

  const openMagnifier = () => {
    handoff.note({ magnified: true });
    setMagnifierOpen(true);
  };

  if (submitState === 'success') {
    return <PostSignActions documentId={document.id} onClose={onClose} />;
  }

  const signerRole = mode.kind === 'signer' ? mode.role : null;
  const signerName = (role: typeof handoffSlots[number]['role']) => signerIdentities.find(i => i.role === role)?.name ?? null;
  const readingBlocked = mode.kind === 'signer' && requireFullRead && !handoff.readingDone;
  const professionalHasFields = slots.some(s => s.role === 'PROFESSIONAL');
  const signerLang: SignerLang = mode.kind === 'signer' || mode.kind === 'return' ? lang : 'es';
  const tx = signerTexts(signerLang);

  return (
    <div className={`${locked ? 'fixed inset-0 z-[80]' : 'relative h-full'} flex flex-col bg-surface-strong dark:bg-surface-dark overflow-hidden`} data-editor-mode={mode.kind} lang={signerLang}>
      <div className="flex items-center justify-between gap-3 px-4 py-3 shrink-0 border-b" style={{ backgroundColor: 'var(--surface-card)', borderColor: 'var(--surface-border)' }}>
        <div className="flex items-center gap-2 min-w-0">
          {signerRole ? <Lock size={16} className="text-brand-500 shrink-0"/> : <PenLine size={16} className="text-brand-500 shrink-0"/>}
          <div className="min-w-0">
            {signerRole ? (
              <>
                <p className="text-sm font-semibold truncate text-ink dark:text-white">{tx.signatureOf(roleLabel(lang, signerRole))}{signerName(signerRole) ? `: ${signerName(signerRole)}` : ''}</p>
                <p className="text-xs text-text-secondary dark:text-text-neutral truncate">{document.filename}</p>
              </>
            ) : (
              <>
                <p className="text-sm font-semibold truncate text-ink dark:text-white">{document.filename}</p>
                <p className="text-xs text-text-secondary dark:text-text-neutral">{document.originPc} · {hasTemplate ? 'Plantilla detectada' : 'Firma requerida'}</p>
              </>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {pdfBlob && !pdfError && (
            <button id="btn-magnify" onClick={openMagnifier} className={toolButton} aria-label="Ver el documento ampliado"><ZoomIn size={14}/>{tx.magnify}</button>
          )}
          {speechAvailable && pdfBlob && !pdfError && (
            <button id="btn-read-aloud" onClick={() => { void toggleSpeech(); }} className={toolButton} aria-pressed={speaking}>
              {speaking ? <><VolumeX size={14}/>{tx.stop}</> : <><Volume2 size={14}/>{tx.readAloud}</>}
            </button>
          )}
          {signerRole && (
            <select id="signer-lang" aria-label={tx.language} value={lang} onChange={e => setLang(e.target.value as SignerLang)}
              className="h-9 px-2 rounded-lg text-xs font-semibold border border-hairline bg-white text-text-secondary">
              {SIGNER_LANGS.map(l => <option key={l} value={l}>{LANG_NAME[l]}</option>)}
            </select>
          )}
          {!locked && (
            <button
              id="editor-close" onClick={onClose} disabled={isSubmitting} aria-label="Cerrar editor sin firmar"
              className="flex items-center justify-center w-8 h-8 rounded-lg text-text-neutral hover:bg-surface-strong dark:hover:bg-surface-dark-elevated transition-colors disabled:opacity-50"
            >
              <X size={18} />
            </button>
          )}
        </div>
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

      {speechInfo && (
        <p role="status" className="px-4 py-2 text-xs bg-amber-50 text-amber-800 border-b border-amber-200 shrink-0">{speechInfo}</p>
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
                  width={containerWidth > 0 ? pdfDisplayWidth(containerWidth) : undefined}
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
                    isEditable={isFieldEditable}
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
            <button onClick={prevPage} disabled={currentPage === 1} aria-label="Página anterior" className="flex items-center justify-center w-10 h-10 rounded-full bg-white dark:bg-surface-dark-elevated border border-hairline dark:border-hairline/30 disabled:opacity-40 hover:bg-surface-soft dark:hover:bg-surface-dark transition-colors"><ChevronLeft size={18} className="text-text-secondary dark:text-text-muted"/></button>
            <span className="text-xs font-medium text-text-secondary dark:text-text-neutral select-none bg-white dark:bg-surface-dark-elevated px-3 py-1.5 rounded-full border border-hairline dark:border-hairline/30">Pág. {currentPage} de {numPages}</span>
            <button onClick={nextPage} disabled={currentPage === numPages} aria-label="Página siguiente" className="flex items-center justify-center w-10 h-10 rounded-full bg-white dark:bg-surface-dark-elevated border border-hairline dark:border-hairline/30 disabled:opacity-40 hover:bg-surface-soft dark:hover:bg-surface-dark transition-colors"><ChevronRight size={18} className="text-text-secondary dark:text-text-muted"/></button>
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
              fallbackEditable ? '' : 'opacity-60',
            ].join(' ')}
            style={{ maxWidth: Math.min(containerWidth - 32, 680) }}
          >
            <div className="flex items-center gap-2 px-4 pt-3 pb-2">
              <PenLine size={13} className="text-blue-400"/>
              <p className="text-xs font-semibold text-text-secondary dark:text-text-muted">Área de firma del paciente (Sin Plantilla)</p>
              {hasSigned && <span className="ml-auto text-[10px] font-medium text-emerald-500 bg-emerald-50 dark:bg-emerald-900/30 px-2 py-0.5 rounded-full">Firmado</span>}
            </div>
            <div className={fallbackEditable ? '' : 'pointer-events-none'}>
              <BiometricSignaturePad
                ref={(ref) => { sigCanvasRefs.current['fallback'] = ref; }}
                onEnd={handleSignEnd}
                penColor="#1e3a8a"
                className="w-full"
                style={{ height: 200 }}
                canvasProps={{ id: 'signature-canvas', 'aria-label': 'Canvas para la firma del paciente' }}
              />
            </div>
            {!hasSigned && (
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none mt-8">
                <p className="text-sm text-text-muted dark:text-text-secondary select-none">
                  {fallbackEditable ? '✍️  Firme aquí' : readingBlocked ? 'Lea todas las páginas para poder firmar' : 'Lo firma el paciente: entréguele la tablet'}
                </p>
              </div>
            )}
            <div className="mx-4 mb-4 border-t border-hairline/50 dark:border-hairline/50/50"/>
          </div>
        )}

        <div className="h-40 shrink-0"/>
      </div>

      <div className="absolute bottom-0 left-0 right-0 px-4 pb-5 pointer-events-none">
        <div className="pointer-events-auto p-3 rounded-xl bg-white/90 dark:bg-surface-dark/90 border border-white/50 dark:border-hairline/30/60 shadow-black/15 space-y-3">
          {/* B3 · Profesional: a quién falta entregar la tablet */}
          {mode.kind === 'professional' && handoffSlots.length > 0 && (
            <div className="flex flex-wrap items-center gap-2" aria-label="Firmantes">
              {handoffSlots.map(s => {
                const done = slotSigned[s.role] === true;
                const rejected = rejection?.role === s.role;
                return (
                  <div key={s.role} className={`flex items-center gap-2 pl-3 pr-1 py-1 rounded-full border text-xs ${rejected ? 'border-red-300 bg-red-50 text-red-800' : done ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : 'border-hairline bg-surface-soft text-text-secondary'}`}>
                    {rejected ? <Ban size={14}/> : done ? <CheckCircle2 size={14}/> : <HandHelping size={14}/>}
                    <span className="font-semibold">{SIGNER_ROLE_LABEL[s.role]}</span>
                    <span data-signer-status={s.role}>{rejected ? (done ? 'deniega (firmado)' : 'deniega sin firmar') : done ? 'firmado' : rejection ? 'no hace falta' : s.required ? 'pendiente' : 'opcional'}</span>
                    {!done && !rejected && !rejection && canReject(s.role) && !document.revokesDocumentId && (
                      <button data-verbal-rejection={s.role} onClick={() => registerVerbalRejection(s.role)} disabled={isSubmitting} className="px-2 py-1 rounded-full font-semibold text-red-700 hover:bg-red-50">Negativa verbal</button>
                    )}
                    <button
                      data-handoff-role={s.role}
                      onClick={() => (done || rejected ? redoHandoff(s.role) : startHandoff(s.role))}
                      disabled={isSubmitting || (!!rejection && !rejected)}
                      className={`px-3 py-1 rounded-full font-semibold ${done ? 'text-text-secondary hover:bg-white' : 'bg-brand-500 text-white'}`}
                    >
                      {done || rejected ? 'Repetir' : 'Entregar la tablet'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex items-center justify-between gap-3">
            {displayError && (
              <div className="flex items-center gap-2 mr-auto min-w-0">
                <AlertTriangle size={14} className="text-red-400 shrink-0"/>
                <p className="text-xs text-red-500 dark:text-red-400">{displayError}</p>
              </div>
            )}

            {mode.kind === 'signer' ? (
              <>
                {!displayError && (
                  <p className="text-sm text-text-secondary dark:text-text-neutral mr-auto flex items-center gap-2">
                    {rejection?.role === signerRole
                      ? <span className="text-red-700 font-semibold flex items-center gap-2"><Ban size={16}/>{tx.rejectingHint}</span>
                      : readingBlocked
                        ? <><BookOpen size={16} className="text-brand-500"/><span aria-live="polite">{tx.readAll(handoff.pagesSeen, numPages)}</span></>
                        : tx.signHint}
                  </p>
                )}
                {signerRole && canReject(signerRole) && !document.revokesDocumentId && (rejection?.role === signerRole
                  ? <button id="btn-withdraw-rejection" onClick={withdrawRejection} className="px-4 py-2.5 rounded-xl text-sm font-medium border border-hairline bg-white text-text-secondary">{tx.withdraw}</button>
                  : <button id="btn-reject-consent" onClick={() => setRejectDialogOpen(true)} className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold border border-red-300 bg-white text-red-700"><Ban size={14}/> {tx.reject}</button>)}
                <button onClick={handleClearSignature} className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium border border-hairline bg-white text-text-secondary">
                  <RotateCcw size={14}/> {tx.clearMine}
                </button>
                <button id="btn-finish-turn" onClick={finishTurn} disabled={readingBlocked} className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold bg-brand-500 text-white disabled:opacity-50">
                  <CheckCircle2 size={14}/> {tx.done}
                </button>
              </>
            ) : (
              <>
                {rejection && !displayError && (
                  <button onClick={cancelRejection} className="text-xs text-text-secondary underline mr-auto">Anular la negativa</button>
                )}
                {submitState === 'idle' && !hasSigned && !rejection && !displayError && (
                  <p className="text-xs text-text-neutral dark:text-text-secondary mr-auto">
                    {handoffSlots.length > 0 ? 'Entregue la tablet a cada firmante y firme sus propios campos.' : 'Firma los campos requeridos para continuar'}
                  </p>
                )}
                {professionalHasFields && (
                  <button
                    id="btn-clear-signature" onClick={handleClearSignature} disabled={isSubmitting} aria-label="Limpiar firmas"
                    className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium transition-all duration-150 border border-hairline dark:border-hairline/30 bg-white dark:bg-surface-dark-elevated text-text-secondary dark:text-text-muted hover:bg-surface-soft dark:hover:bg-surface-dark disabled:opacity-40 disabled:pointer-events-none"
                  >
                    <RotateCcw size={14} /> Borrar mi firma
                  </button>
                )}
                <button
                  id="btn-confirm-sign" onClick={() => { void handleConfirm(); }} disabled={isSubmitting || !canConfirm} aria-label="Confirmar firma y enviar documento"
                  className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold transition-all duration-150 bg-gradient-to-r bg-brand-500 text-white hover:from-blue-600 hover:to-indigo-600 disabled:opacity-50 disabled:pointer-events-none"
                >
                  {isSubmitting ? <><Loader2 size={14} className="animate-spin"/>Enviando…</> : rejection ? <><Ban size={14} />Registrar la negativa</> : <><CheckCircle2 size={14} />Confirmar</>}
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {isSubmitting && (
        <div className="absolute inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-white/60 dark:bg-surface-dark/70" aria-live="assertive" aria-label="Enviando firma al servidor">
          <div className="relative flex items-center justify-center w-16 h-16"><Loader2 size={40} className="text-blue-400 animate-spin"/><span className="absolute w-8 h-8 rounded-full bg-brand-500/10 dark:bg-brand-500/10"/></div>
          <p className="text-sm font-medium text-text-secondary dark:text-text-muted">Registrando campos…</p>
        </div>
      )}

      {/* B3 · Traspaso */}
      {mode.kind === 'prepare' && (
        <SignerIdentityDialog
          slots={handoffSlots.filter(s => s.role === mode.role)}
          initial={signerIdentities}
          extractedMetadata={document.extractedMetadata}
          onConfirm={confirmPreparedIdentity}
          onCancel={handoff.cancel}
          confirmLabel="Continuar"
        />
      )}
      {mode.kind === 'handover' && (
        <HandoverScreen
          role={mode.role}
          signerName={signerName(mode.role)}
          documentName={document.filename}
          requireFullRead={requireFullRead}
          onBegin={() => handoff.begin(mode.role)}
          onCancel={handoff.cancel}
        />
      )}
      {mode.kind === 'return' && <ReturnScreen role={mode.role} onUnlock={handoff.askUnlock} title={tx.thanks} message={tx.handBack}/>}
      {mode.kind === 'unlock' && (
        <div className="fixed inset-0 z-[97]">
          <PinVerification
            title="Recuperar la tablet"
            subtitle={<>Introduzca su PIN para volver al documento como profesional.</>}
            onSuccess={handoff.unlocked}
            onCancel={handoff.cancelUnlock}
          />
        </div>
      )}
      {rejectDialogOpen && mode.kind === 'signer' && (
        <RejectConsentDialog
          texts={tx}
          onReject={(reason, willSign) => { setRejectDialogOpen(false); rejectConsent(reason, willSign); }}
          onCancel={() => setRejectDialogOpen(false)}
        />
      )}
      {reasonRequest && rejection && !isSubmitting && (
        <VerbalReasonDialog role={rejection.role} initialReason={rejection.reason} onConfirm={confirmRejectionReason} onCancel={dismissReason}/>
      )}
      {magnifierOpen && pdfBlob && (
        <Magnifier
          file={pdfBlob}
          page={currentPage}
          numPages={numPages}
          onPage={setCurrentPage}
          speaking={speaking}
          onToggleSpeech={() => { void toggleSpeech(); }}
          speechAvailable={speechAvailable}
          onClose={() => setMagnifierOpen(false)}
        />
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
            <p className="text-text-secondary dark:text-text-neutral mb-6 text-lg">
              {locked ? 'Si no continúa, se le pedirá que devuelva la tablet en' : 'La sesión se cerrará por inactividad en'} <strong className="text-orange-500">{remainingWarningTime}</strong> segundos.
            </p>
            <p className="text-sm text-text-neutral">Toca la pantalla para continuar.</p>
          </div>
        </div>
      )}
    </div>
  );
}
