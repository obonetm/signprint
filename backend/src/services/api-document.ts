import { DOCUMENT_STATUS, PURGED_FILENAME } from '../constants';

/**
 * D1/D2 · Documento tal como lo ven la API v1 y los webhooks: estado, consentimiento, verificación.
 * Nunca datos del paciente ni rutas internas.
 */

/** Representación pública de un documento (sin datos del paciente ni rutas internas). */
type DocRow = {
  id: string; externalId: string | null; status: string; filename: string; templateId: string | null;
  createdAt: Date; signedAt: Date | null; consentDecision: string | null; revokedAt: Date | null;
  revokedByDocumentId: string | null; revokesDocumentId: string | null; verificationCode: string | null;
  signedPdfSha256: string | null; template?: { name: string } | null;
};
export function toApiDocument(d: DocRow) {
  return {
    id: d.id,
    externalId: d.externalId,
    status: d.status,
    filename: d.filename === PURGED_FILENAME ? null : d.filename,
    template: d.templateId ? { id: d.templateId, name: d.template?.name ?? null } : null,
    createdAt: d.createdAt,
    signedAt: d.signedAt,
    consent: d.status !== DOCUMENT_STATUS.COMPLETED ? null : d.consentDecision === 'REJECTED' ? 'REJECTED' : d.revokedAt ? 'REVOKED' : 'GRANTED',
    revokedAt: d.revokedAt,
    revokedByDocumentId: d.revokedByDocumentId,
    revokesDocumentId: d.revokesDocumentId,
    verificationCode: d.verificationCode,
    signedPdfSha256: d.signedPdfSha256,
    purged: d.filename === PURGED_FILENAME,
  };
}

export const DOC_SELECT = {
  id: true, externalId: true, status: true, filename: true, templateId: true, createdAt: true, signedAt: true,
  consentDecision: true, revokedAt: true, revokedByDocumentId: true, revokesDocumentId: true,
  verificationCode: true, signedPdfSha256: true, template: { select: { name: true } },
} as const;

