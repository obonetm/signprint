/**
 * SEC-9: aviso de sellado con el certificado autofirmado de pruebas del motor (ENGINE_DEV_CERT).
 * El backend lo informa en GET /api/health/details (solo IT): `sealing.testCertificate` mientras el motor
 * selle así, y `sealing.testCertificateDocuments` con los documentos del departamento ya sellados así.
 */
export interface SealingStatus {
  testCertificate: boolean;
  testCertificateDocuments: number | null;
}

/** Lee `sealing` de la respuesta de /api/health/details; null si no viene o no tiene la forma esperada. */
export function parseSealingStatus(body: unknown): SealingStatus | null {
  if (!body || typeof body !== 'object') return null;
  const sealing = (body as { sealing?: unknown }).sealing;
  if (!sealing || typeof sealing !== 'object') return null;
  const s = sealing as Record<string, unknown>;
  const docs = s.testCertificateDocuments;
  return {
    testCertificate: s.testCertificate === true,
    testCertificateDocuments: typeof docs === 'number' && Number.isInteger(docs) && docs >= 0 ? docs : null,
  };
}

/**
 * Decisión 2026-11-28: IT puede dar por revisados los documentos ya sellados con el certificado de pruebas
 * (POST /api/health/test-certificate/ack). Mientras el motor siga sellando así, el aviso no se puede cerrar.
 * `testCertificateDocuments` cuenta solo los posteriores al último reconocimiento.
 */
export function canAcknowledge(status: SealingStatus | null): boolean {
  return !!status && !status.testCertificate && (status.testCertificateDocuments ?? 0) > 0;
}

/** Texto del aviso para IT, o null si no hay nada que avisar. */
export function sealingWarning(status: SealingStatus | null): string | null {
  if (!status) return null;
  const docs = status.testCertificateDocuments ?? 0;
  const affected = docs === 1 ? '1 documento de este departamento se ha sellado así' : `${docs} documentos de este departamento se han sellado así`;
  if (status.testCertificate) {
    return docs > 0
      ? `El servidor está sellando con un CERTIFICADO DE PRUEBAS: los PDF firmados no tienen validez legal. ${affected} y habrá que volver a firmarlos.`
      : 'El servidor está sellando con un CERTIFICADO DE PRUEBAS: los PDF firmados no tienen validez legal. Suba el certificado del hospital en SuperAdmin → Certificado de sello.';
  }
  if (docs > 0) {
    return `${affected} con un CERTIFICADO DE PRUEBAS (sin validez legal) y habrá que volver a firmarlos. En Auditoría, los eventos de firma de esos documentos llevan la marca «CERTIFICADO DE PRUEBAS» (también en la exportación).`;
  }
  return null;
}
