import { X, PenLine, ShieldCheck, ZoomIn, Volume2, VolumeX, Lock } from 'lucide-react';
import type { Document } from '../../../types/index';
import { LANG_NAME, roleLabel, SIGNER_LANGS, type SignerLang, type SignerTexts } from '../i18n';
import type { DocSignerRole } from '../signers';

const toolButton = 'inline-flex items-center gap-1.5 px-3 h-9 rounded-lg text-xs font-semibold border border-hairline dark:border-hairline/30 bg-white dark:bg-surface-dark-elevated text-text-secondary dark:text-text-muted hover:bg-surface-soft disabled:opacity-40';

interface EditorHeaderProps {
  document: Document;
  hasTemplate: boolean;
  /** Rol de quien tiene la tablet (null: el profesional). */
  signerRole: DocSignerRole | null;
  signerName: (role: DocSignerRole) => string | null;
  lang: SignerLang;
  onLangChange: (lang: SignerLang) => void;
  tx: SignerTexts;
  /** El PDF está cargado: se puede ampliar y leer en voz alta. */
  pdfReady: boolean;
  speechAvailable: boolean;
  speaking: boolean;
  onMagnify: () => void;
  onToggleSpeech: () => void;
  locked: boolean;
  isSubmitting: boolean;
  onClose: () => void;
}

/** Cabecera del editor: documento o firmante, herramientas de lectura (B3), idioma (F4) y cierre. */
export function EditorHeader({
  document, hasTemplate, signerRole, signerName, lang, onLangChange, tx, pdfReady,
  speechAvailable, speaking, onMagnify, onToggleSpeech, locked, isSubmitting, onClose,
}: EditorHeaderProps) {
  return (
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
        {pdfReady && (
          <button id="btn-magnify" onClick={onMagnify} className={toolButton} aria-label="Ver el documento ampliado"><ZoomIn size={14}/>{tx.magnify}</button>
        )}
        {speechAvailable && pdfReady && (
          <button id="btn-read-aloud" onClick={onToggleSpeech} className={toolButton} aria-pressed={speaking}>
            {speaking ? <><VolumeX size={14}/>{tx.stop}</> : <><Volume2 size={14}/>{tx.readAloud}</>}
          </button>
        )}
        {signerRole && (
          <select id="signer-lang" aria-label={tx.language} value={lang} onChange={e => onLangChange(e.target.value as SignerLang)}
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
  );
}

interface PrivacyNoticeBarProps {
  text: string;
  expanded: boolean;
  onToggle: () => void;
}

/** F7: información al interesado (RGPD art. 13), antes de firmar. */
export function PrivacyNoticeBar({ text, expanded, onToggle }: PrivacyNoticeBarProps) {
  return (
    <div id="privacy-notice" role="note" aria-label="Información sobre protección de datos" className="flex items-start gap-2 px-4 py-2 shrink-0 border-b text-xs bg-brand-500/5 text-text-secondary dark:text-text-muted" style={{ borderColor: 'var(--surface-border)' }}>
      <ShieldCheck size={14} className="text-brand-500 shrink-0 mt-0.5"/>
      <p id="privacy-notice-text" className={`flex-1 whitespace-pre-line ${expanded ? 'max-h-48 overflow-y-auto' : 'line-clamp-2'}`}>{text}</p>
      <button
        onClick={onToggle}
        className="shrink-0 font-semibold text-brand-500 hover:underline"
        aria-expanded={expanded}
        aria-controls="privacy-notice-text"
      >
        {expanded ? 'Ver menos' : 'Leer todo'}
      </button>
    </div>
  );
}
