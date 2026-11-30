/**
 * ADR-0019: certificado de sello ÚNICO del hospital. Lo sube SuperAdmin («Certificado de sello») y el panel de IT lo
 * muestra en solo lectura. Sin secretos: solo titular, emisor y caducidad.
 */
export interface SealCertificateStatus {
  configured: boolean;
  subject: string | null;
  issuer: string | null;
  notAfter: string | null;
  daysRemaining: number | null;
  expiringSoon: boolean;
  expired: boolean;
  uploadedAt: string | null;
}

/** Texto del estado para IT y SuperAdmin. */
export function sealCertificateText(status: SealCertificateStatus): string {
  if (!status.configured) {
    return 'No hay certificado de sello del hospital en la pantalla de SuperAdmin: se sella con el certificado del motor, si lo tiene configurado.';
  }
  const holder = status.subject ? `Titular: ${status.subject}. ` : '';
  if (status.notAfter === null) return `${holder}Caducidad desconocida.`;
  const day = status.notAfter.slice(0, 10);
  if (status.expired) return `${holder}El certificado CADUCÓ el ${day}. No se puede firmar hasta que SuperAdmin suba uno nuevo.`;
  return `${holder}Caduca el ${day} (quedan ${status.daysRemaining} días).${status.expiringSoon ? ' Hay que renovarlo cuanto antes.' : ''}`;
}

/** Si hay que avisar (caducado o a punto de caducar). */
export const sealCertificateNeedsAttention = (status: SealCertificateStatus): boolean =>
  status.configured && (status.expired || status.expiringSoon);
