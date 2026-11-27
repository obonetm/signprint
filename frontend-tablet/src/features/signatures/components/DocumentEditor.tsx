import { useRef, useState, useEffect } from 'react';
import { pdfjs } from 'react-pdf';
import { PostSignActions } from './PostSignActions';
import type { Document } from '../../../types/index';
import { useDocumentEditorPdf } from '../hooks/useDocumentEditorPdf';
import { useDocumentEditor } from '../hooks/useDocumentEditor';
import { useReadAloud } from '../hooks/useReadAloud';
import { DocumentOverlayLayer } from './DocumentOverlayLayer';
import { signerTexts, type SignerLang } from '../i18n';
import type { DocSignerRole } from '../signers';
import { EditorHeader, PrivacyNoticeBar } from './EditorHeader';
import { PageNavigator, PdfPageView } from './PdfPageView';
import { FallbackSignatureZone } from './FallbackSignatureZone';
import { SignerProgressChips } from './SignerProgressChips';
import { EditorActionBar, ProfessionalActions, SignerActions } from './EditorActionBar';
import { EditorOverlays } from './EditorOverlays';

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.mjs',
  import.meta.url,
).toString();

interface DocumentEditorProps {
  document: Document;
  onClose: () => void;
}

/** Ancho disponible del contenedor del PDF (la página se ajusta a él). */
function useContainerWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number>(0);

  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    const observer = new ResizeObserver(([entry]) => {
      setWidth(entry.contentRect.width);
    });
    observer.observe(container);
    setWidth(container.clientWidth);
    return () => observer.disconnect();
  }, []);

  return [ref, width] as const;
}

export function DocumentEditor({ document, onClose }: DocumentEditorProps) {
  const pdf = useDocumentEditorPdf(document);
  const { numPages, currentPage, pdfError, pdfBlob } = pdf;

  const editor = useDocumentEditor(document, onClose, pdfBlob, { numPages, currentPage });
  const {
    hasTemplate, slots, handoffSlots, signerIdentities, handoff, locked, requireFullRead,
    rejection, isSubmitting, displayError, submitState,
  } = editor;
  const { mode } = handoff;
  const [noticeExpanded, setNoticeExpanded] = useState(false);
  const [justification, setJustification] = useState('');

  const [pdfContainerRef, containerWidth] = useContainerWidth();

  /** F4: idioma de las pantallas del firmante (el profesional las ve en castellano). */
  const [lang, setLang] = useState<SignerLang>('es');
  const signerLang: SignerLang = mode.kind === 'signer' || mode.kind === 'return' ? lang : 'es';
  const tx = signerTexts(signerLang);

  // ── B3: lectura en voz alta (CFG-8: en el idioma del firmante) y vista ampliada ──
  const { speaking, speechInfo, speechAvailable, toggleSpeech } = useReadAloud({
    currentPage, modeKind: mode.kind, pageText: pdf.pageText, onRead: () => handoff.note({ readAloud: true }),
    speechLang: tx.speechLang, noReadableText: tx.noReadableText,
  });
  const [magnifierOpen, setMagnifierOpen] = useState(false);
  const [rejectDialogOpen, setRejectDialogOpen] = useState(false);

  const openMagnifier = () => {
    handoff.note({ magnified: true });
    setMagnifierOpen(true);
  };

  if (submitState === 'success') {
    return <PostSignActions documentId={document.id} onClose={onClose} />;
  }

  const signerRole = mode.kind === 'signer' ? mode.role : null;
  const signerName = (role: DocSignerRole) => signerIdentities.find(i => i.role === role)?.name ?? null;
  const readingBlocked = mode.kind === 'signer' && requireFullRead && !handoff.readingDone;
  const professionalHasFields = slots.some(s => s.role === 'PROFESSIONAL');
  const revokes = !!document.revokesDocumentId;

  return (
    <div className={`${locked ? 'fixed inset-0 z-[80]' : 'relative h-full'} flex flex-col bg-surface-strong dark:bg-surface-dark overflow-hidden`} data-editor-mode={mode.kind} lang={signerLang}>
      <EditorHeader
        document={document} hasTemplate={hasTemplate} signerRole={signerRole} signerName={signerName}
        lang={lang} onLangChange={setLang} tx={tx} pdfReady={!!pdfBlob && !pdfError}
        speechAvailable={speechAvailable} speaking={speaking} onMagnify={openMagnifier} onToggleSpeech={() => { void toggleSpeech(); }}
        locked={locked} isSubmitting={isSubmitting} onClose={onClose}
      />

      {editor.privacyNotice && (
        <PrivacyNoticeBar text={editor.privacyNotice} expanded={noticeExpanded} onToggle={() => setNoticeExpanded(v => !v)}/>
      )}

      {speechInfo && (
        <p role="status" className="px-4 py-2 text-xs bg-amber-50 text-amber-800 border-b border-amber-200 shrink-0">{speechInfo}</p>
      )}

      <div ref={pdfContainerRef} className="relative flex-1 overflow-y-auto overflow-x-hidden flex flex-col items-center py-4">
        <PdfPageView
          pdfBlob={pdfBlob} pdfError={pdfError} currentPage={currentPage} containerWidth={containerWidth}
          onLoadSuccess={pdf.onDocumentLoadSuccess} onLoadError={pdf.onDocumentLoadError}
          overlay={hasTemplate && (
            <DocumentOverlayLayer
              templateElements={editor.templateElements}
              currentPage={currentPage}
              containerWidth={containerWidth}
              fieldValues={editor.fieldValues}
              setFieldValues={editor.setFieldValues}
              sigCanvasRefs={editor.sigCanvasRefs}
              handleSignEnd={editor.handleSignEnd}
              isEditable={editor.isFieldEditable}
            />
          )}
        />

        <PageNavigator currentPage={currentPage} numPages={numPages} onPrev={pdf.prevPage} onNext={pdf.nextPage}/>

        {!hasTemplate && (
          <FallbackSignatureZone
            hasSigned={editor.hasSigned} editable={editor.fallbackEditable} readingBlocked={readingBlocked}
            containerWidth={containerWidth} sigCanvasRefs={editor.sigCanvasRefs} onSignEnd={editor.handleSignEnd}
          />
        )}

        <div className="h-40 shrink-0"/>
      </div>

      <EditorActionBar
        displayError={displayError}
        chips={mode.kind === 'professional' && handoffSlots.length > 0 && (
          <SignerProgressChips
            slots={handoffSlots} slotSigned={editor.slotSigned} rejection={rejection} revokes={revokes} isSubmitting={isSubmitting}
            onStart={editor.startHandoff} onRedo={editor.redoHandoff} onVerbalRejection={editor.registerVerbalRejection}
          />
        )}
      >
        {mode.kind === 'signer' ? (
          <SignerActions
            signerRole={signerRole} tx={tx} displayError={displayError} rejection={rejection}
            readingBlocked={readingBlocked} pagesSeen={handoff.pagesSeen} numPages={numPages} revokes={revokes}
            onWithdrawRejection={editor.withdrawRejection} onOpenReject={() => setRejectDialogOpen(true)}
            onClear={editor.handleClearSignature} onFinish={editor.finishTurn}
          />
        ) : (
          <ProfessionalActions
            displayError={displayError} rejection={rejection} hasHandoff={handoffSlots.length > 0}
            showIdleHint={submitState === 'idle' && !editor.hasSigned && !rejection && !displayError}
            professionalHasFields={professionalHasFields} isSubmitting={isSubmitting} canConfirm={editor.canConfirm}
            onCancelRejection={editor.cancelRejection} onClear={editor.handleClearSignature}
            onConfirm={() => { void editor.handleConfirm(); }}
          />
        )}
      </EditorActionBar>

      <EditorOverlays
        editor={editor} document={document} tx={tx} signerName={signerName}
        rejectDialogOpen={rejectDialogOpen} onRejectDialogClose={() => setRejectDialogOpen(false)}
        justification={justification} onJustificationChange={setJustification}
        magnifier={{
          open: magnifierOpen, file: pdfBlob, page: currentPage, numPages, onPage: pdf.setCurrentPage,
          speaking, speechAvailable, onToggleSpeech: () => { void toggleSpeech(); }, onClose: () => setMagnifierOpen(false),
        }}
      />
    </div>
  );
}
