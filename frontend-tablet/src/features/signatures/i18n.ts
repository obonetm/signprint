// ============================================================================
// Textos de las pantallas del firmante (plan de evolución, F4)
// ============================================================================
// Lo que ve el paciente (o su representante, testigo…) con la tablet en la mano: castellano,
// catalán e inglés. Las pantallas del profesional siguen en castellano.
// ============================================================================

import type { DocSignerRole } from './signers';

export const SIGNER_LANGS = ['es', 'ca', 'en'] as const;
export type SignerLang = typeof SIGNER_LANGS[number];
export const LANG_NAME: Record<SignerLang, string> = { es: 'Castellano', ca: 'Català', en: 'English' };

const ROLE: Record<SignerLang, Record<DocSignerRole, string>> = {
  es: { PATIENT: 'Paciente', REPRESENTATIVE: 'Representante legal', WITNESS: 'Testigo', INTERPRETER: 'Intérprete', PROFESSIONAL: 'Profesional responsable' },
  ca: { PATIENT: 'Pacient', REPRESENTATIVE: 'Representant legal', WITNESS: 'Testimoni', INTERPRETER: 'Intèrpret', PROFESSIONAL: 'Professional responsable' },
  en: { PATIENT: 'Patient', REPRESENTATIVE: 'Legal representative', WITNESS: 'Witness', INTERPRETER: 'Interpreter', PROFESSIONAL: 'Responsible professional' },
};

const TEXT = {
  es: {
    signatureOf: (role: string) => `Firma de ${role.toLowerCase()}`,
    readAll: (seen: number, total: number) => `Lea todas las páginas antes de firmar: ${seen} de ${total}`,
    signHint: 'Firme en los recuadros con su nombre y pulse «He terminado».',
    rejectingHint: 'No da su consentimiento: firme para dejar constancia de su negativa.',
    clearMine: 'Borrar mi firma',
    done: 'He terminado',
    reject: 'No doy mi consentimiento',
    withdraw: 'Sí doy mi consentimiento',
    magnify: 'Ampliar',
    readAloud: 'Leer en voz alta',
    stop: 'Detener',
    language: 'Idioma',
    thanks: 'Gracias',
    handBack: 'Devuelva la tablet al profesional que le atiende.',
    rejectTitle: 'No doy mi consentimiento',
    rejectBody: 'Tiene derecho a no dar su consentimiento. El documento quedará registrado como denegado. Si quiere, indique el motivo.',
    reasonPlaceholder: 'Motivo (opcional)',
    signRefusal: '¿Quiere firmar para dejar constancia de su negativa?',
    back: 'Volver',
    noSign: 'Prefiero no firmar',
    willSign: 'Firmaré mi negativa',
  },
  ca: {
    signatureOf: (role: string) => `Signatura de ${role.toLowerCase()}`,
    readAll: (seen: number, total: number) => `Llegiu totes les pàgines abans de signar: ${seen} de ${total}`,
    signHint: 'Signeu als requadres amb el vostre nom i premeu «He acabat».',
    rejectingHint: 'No doneu el consentiment: signeu per deixar constància de la negativa.',
    clearMine: 'Esborra la meva signatura',
    done: 'He acabat',
    reject: 'No dono el meu consentiment',
    withdraw: 'Sí que dono el meu consentiment',
    magnify: 'Amplia',
    readAloud: 'Llegeix en veu alta',
    stop: 'Atura',
    language: 'Idioma',
    thanks: 'Gràcies',
    handBack: 'Torneu la tauleta al professional que us atén.',
    rejectTitle: 'No dono el meu consentiment',
    rejectBody: 'Teniu dret a no donar el consentiment. El document quedarà registrat com a denegat. Si voleu, indiqueu-ne el motiu.',
    reasonPlaceholder: 'Motiu (opcional)',
    signRefusal: 'Voleu signar per deixar constància de la negativa?',
    back: 'Torna',
    noSign: 'Prefereixo no signar',
    willSign: 'Signaré la negativa',
  },
  en: {
    signatureOf: (role: string) => `Signature: ${role.toLowerCase()}`,
    readAll: (seen: number, total: number) => `Please read every page before signing: ${seen} of ${total}`,
    signHint: 'Sign in the boxes with your name and tap “I’m done”.',
    rejectingHint: 'You do not give your consent: sign to record your refusal.',
    clearMine: 'Clear my signature',
    done: 'I’m done',
    reject: 'I do not consent',
    withdraw: 'I do consent',
    magnify: 'Zoom',
    readAloud: 'Read aloud',
    stop: 'Stop',
    language: 'Language',
    thanks: 'Thank you',
    handBack: 'Please hand the tablet back to the professional.',
    rejectTitle: 'I do not consent',
    rejectBody: 'You have the right not to give your consent. The document will be recorded as refused. You may give a reason if you wish.',
    reasonPlaceholder: 'Reason (optional)',
    signRefusal: 'Would you like to sign to record your refusal?',
    back: 'Back',
    noSign: 'I prefer not to sign',
    willSign: 'I will sign my refusal',
  },
} satisfies Record<SignerLang, Record<string, unknown>>;

export type SignerTexts = typeof TEXT.es;
export const signerTexts = (lang: SignerLang): SignerTexts => TEXT[lang];
export const roleLabel = (lang: SignerLang, role: DocSignerRole): string => ROLE[lang][role];
