/**
 * ADR-0017: aviso de sellado sin sello de tiempo. El backend lo informa en GET /api/health/details (solo IT):
 * `sealing.tsa.configured` (TSA en la pantalla de SuperAdmin o en el motor; null si no se sabe) y
 * `sealing.tsa.documentsWithoutTimestamp` (documentos del departamento sellados sin sello de tiempo, a la espera del
 * sello posterior).
 */
export interface TsaStatus {
  configured: boolean | null;
  documentsWithoutTimestamp: number | null;
}

/** Lee `sealing.tsa`; null si no viene o no tiene la forma esperada. */
export function parseTsaStatus(body: unknown): TsaStatus | null {
  if (!body || typeof body !== 'object') return null;
  const sealing = (body as { sealing?: unknown }).sealing;
  if (!sealing || typeof sealing !== 'object') return null;
  const tsa = (sealing as { tsa?: unknown }).tsa;
  if (!tsa || typeof tsa !== 'object') return null;
  const t = tsa as Record<string, unknown>;
  const docs = t.documentsWithoutTimestamp;
  return {
    configured: typeof t.configured === 'boolean' ? t.configured : null,
    documentsWithoutTimestamp: typeof docs === 'number' && Number.isInteger(docs) && docs >= 0 ? docs : null,
  };
}

/** Texto del aviso para IT, o null si no hay nada que avisar. */
export function tsaWarning(status: TsaStatus | null): string | null {
  if (!status) return null;
  const docs = status.documentsWithoutTimestamp ?? 0;
  const affected = docs === 1 ? '1 documento de este departamento está' : `${docs} documentos de este departamento están`;
  if (status.configured === false) {
    return docs > 0
      ? `No hay servicio de sellado de tiempo (TSA) configurado: los documentos se firman con la hora del servidor. ${affected} sin sello de tiempo; lo recibirán al configurar la TSA.`
      : 'No hay servicio de sellado de tiempo (TSA) configurado: los documentos se firman con la hora del servidor. Pida a SuperAdmin que configure la TSA en «Sello de tiempo».';
  }
  if (status.configured === true && docs > 0) {
    return `${affected} sin sello de tiempo: el sello posterior se añade automáticamente (cada hora).`;
  }
  return null;
}
