/**
 * Cliente de la API v1 de ClinicSign (plan de evolución, D5).
 *
 * Sin dependencias: usa fetch, FormData y Blob (Node 18+ o navegador). Tipos alineados con
 * GET /api/v1/openapi.json. Incluye la verificación de la firma de los webhooks (D2).
 *
 *   const client = new ClinicSignClient({ baseUrl: 'https://clinicsign.hospital.local', apiKey: process.env.CLINICSIGN_API_KEY! });
 *   const doc = await client.createDocument({ pdf, filename: 'consentimiento.pdf', externalId: 'HIS-123', patient: { nhc: '445566' } });
 */

export type DocumentStatus = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'CANCELLED' | 'MARKING_FOR_DELETION' | 'EXPIRED';
export type ConsentState = 'GRANTED' | 'REJECTED' | 'REVOKED' | null;

export interface ClinicSignDocument {
  id: string;
  externalId: string | null;
  status: DocumentStatus;
  filename: string | null;
  template: { id: string; name: string | null } | null;
  createdAt: string;
  signedAt: string | null;
  consent: ConsentState;
  revokedAt: string | null;
  revokedByDocumentId: string | null;
  revokesDocumentId: string | null;
  verificationCode: string | null;
  signedPdfSha256: string | null;
  purged: boolean;
}

export interface PatientData { nhc?: string; dni?: string; nombre?: string; apellido1?: string; apellido2?: string }

export interface CreateDocumentInput {
  /** El PDF: Blob/File, Uint8Array o ArrayBuffer (máx. 20 MB) */
  pdf: Blob | Uint8Array | ArrayBuffer;
  filename?: string;
  templateId?: string;
  /** Único por departamento: reintentar con el mismo externalId devuelve 409 en lugar de duplicar */
  externalId?: string;
  originPc?: string;
  patient?: PatientData;
}

export interface ListDocumentsQuery { status?: DocumentStatus; externalId?: string; since?: string | Date; limit?: number; cursor?: string }

export const WEBHOOK_EVENTS = [
  'document.created', 'document.locked', 'document.completed', 'document.consent_rejected',
  'document.consent_revoked', 'document.cancelled', 'document.expired',
] as const;
export type WebhookEvent = typeof WEBHOOK_EVENTS[number];

export interface ClinicSignWebhook { id: string; url: string; events: Array<WebhookEvent | '*'>; active: boolean; createdBy: string; createdAt: string }
export interface WebhookPayload { id: string; event: WebhookEvent; createdAt: string; data: ClinicSignDocument }

/** Error de la API: { error: { code, message } } con el estado HTTP. */
export class ClinicSignApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string, public readonly retryAfterSeconds?: number) {
    super(message);
    this.name = 'ClinicSignApiError';
  }
}

export interface ClientOptions {
  /** URL del servidor, sin /api/v1 (p. ej. https://clinicsign.hospital.local) */
  baseUrl: string;
  /** Clave de API del departamento (clinicsign_…) */
  apiKey: string;
  /** fetch alternativo (pruebas, proxy) */
  fetch?: typeof fetch;
  /** Milisegundos por petición (por defecto 30 000) */
  timeoutMs?: number;
}

export class ClinicSignClient {
  private readonly base: string;
  private readonly f: typeof fetch;

  constructor(private readonly opts: ClientOptions) {
    if (!/^clinicsign_[0-9a-f]{12}_/.test(opts.apiKey)) throw new Error('apiKey no tiene el formato clinicsign_…');
    this.base = `${opts.baseUrl.replace(/\/+$/, '')}/api/v1`;
    this.f = opts.fetch ?? fetch;
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await this.f(`${this.base}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${this.opts.apiKey}`, Accept: 'application/json', ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 30_000),
    });
    if (!res.ok) {
      let code = 'HTTP_ERROR';
      let message = `HTTP ${res.status}`;
      try {
        const body = (await res.json()) as { error?: { code?: string; message?: string } };
        code = body.error?.code ?? code;
        message = body.error?.message ?? message;
      } catch { /* cuerpo no JSON */ }
      const retry = Number(res.headers.get('retry-after')) || undefined;
      throw new ClinicSignApiError(res.status, code, message, retry);
    }
    return res;
  }

  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    return (await (await this.request(path, init)).json()) as T;
  }

  /** Crea un documento para firmar en las tablets del departamento. */
  async createDocument(input: CreateDocumentInput): Promise<ClinicSignDocument> {
    const form = new FormData();
    const blob = input.pdf instanceof Blob ? input.pdf : new Blob([input.pdf as ArrayBuffer], { type: 'application/pdf' });
    form.append('pdf', blob, input.filename ?? 'documento.pdf');
    if (input.filename) form.append('filename', input.filename);
    if (input.templateId) form.append('templateId', input.templateId);
    if (input.externalId) form.append('externalId', input.externalId);
    if (input.originPc) form.append('originPc', input.originPc);
    if (input.patient) form.append('patient', JSON.stringify(input.patient));
    return this.json<ClinicSignDocument>('/documents', { method: 'POST', body: form });
  }

  async getDocument(id: string): Promise<ClinicSignDocument> {
    return this.json<ClinicSignDocument>(`/documents/${encodeURIComponent(id)}`);
  }

  /** Busca por externalId (null si no existe). */
  async findByExternalId(externalId: string): Promise<ClinicSignDocument | null> {
    const page = await this.listDocuments({ externalId, limit: 1 });
    return page.items[0] ?? null;
  }

  async listDocuments(q: ListDocumentsQuery = {}): Promise<{ items: ClinicSignDocument[]; nextCursor: string | null }> {
    const params = new URLSearchParams();
    if (q.status) params.set('status', q.status);
    if (q.externalId) params.set('externalId', q.externalId);
    if (q.since) params.set('since', q.since instanceof Date ? q.since.toISOString() : q.since);
    if (q.limit) params.set('limit', String(q.limit));
    if (q.cursor) params.set('cursor', q.cursor);
    const qs = params.toString();
    return this.json(`/documents${qs ? `?${qs}` : ''}`);
  }

  /** Recorre todas las páginas. */
  async *iterateDocuments(q: Omit<ListDocumentsQuery, 'cursor'> = {}): AsyncGenerator<ClinicSignDocument, void, undefined> {
    let cursor: string | undefined;
    do {
      const page = await this.listDocuments({ ...q, cursor });
      yield* page.items;
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
  }

  /** PDF firmado (PAdES). Comprueba que su SHA-256 coincide con el que declara el servidor. */
  async downloadSignedPdf(id: string): Promise<{ pdf: Uint8Array; sha256: string | null }> {
    const res = await this.request(`/documents/${encodeURIComponent(id)}/signed-pdf`, { headers: { Accept: 'application/pdf' } });
    const pdf = new Uint8Array(await res.arrayBuffer());
    const declared = res.headers.get('x-signed-pdf-sha256');
    if (declared) {
      const actual = await sha256Hex(pdf);
      if (actual !== declared.toLowerCase()) throw new ClinicSignApiError(502, 'HASH_MISMATCH', 'El PDF recibido no coincide con su huella SHA-256.');
    }
    return { pdf, sha256: declared };
  }

  async cancelDocument(id: string): Promise<ClinicSignDocument> {
    return this.json<ClinicSignDocument>(`/documents/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
  }

  /** Espera a que el documento salga de PENDING/PROCESSING (mejor usar webhooks en producción). */
  async waitForFinalStatus(id: string, { intervalMs = 10_000, timeoutMs = 3_600_000 } = {}): Promise<ClinicSignDocument> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const doc = await this.getDocument(id);
      if (doc.status !== 'PENDING' && doc.status !== 'PROCESSING') return doc;
      if (Date.now() + intervalMs > end) throw new ClinicSignApiError(408, 'TIMEOUT', 'El documento sigue pendiente.');
      await new Promise(r => setTimeout(r, intervalMs));
    }
  }

  listWebhooks(): Promise<ClinicSignWebhook[]> {
    return this.json('/webhooks');
  }

  /** Crea un webhook. El secreto de firma solo se devuelve aquí: guárdelo. */
  createWebhook(url: string, events: Array<WebhookEvent | '*'>): Promise<{ webhook: ClinicSignWebhook; secret: string }> {
    return this.json('/webhooks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, events }) });
  }

  async deleteWebhook(id: string): Promise<void> {
    await this.request(`/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }
}

// ── Webhooks: verificación en el receptor ────────────────────────────────────

async function hmacHex(secret: string, data: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data as unknown as ArrayBuffer);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export interface WebhookHeaders { 'x-clinicsign-signature'?: string | null; 'x-clinicsign-timestamp'?: string | null }

/**
 * Verifica un aviso recibido: firma HMAC-SHA256 de `${timestamp}.${cuerpo}` y antigüedad máxima.
 * Use el cuerpo EXACTO recibido (texto sin reparsear). Devuelve el aviso o lanza un error.
 * Descarte además los duplicados por `payload.id` (= cabecera X-ClinicSign-Delivery): un aviso puede llegar más de una vez.
 */
export async function verifyWebhook(rawBody: string, headers: WebhookHeaders, secret: string, toleranceSeconds = 300, nowMs = Date.now()): Promise<WebhookPayload> {
  const signature = headers['x-clinicsign-signature'] ?? '';
  const timestamp = Number(headers['x-clinicsign-timestamp']);
  if (!Number.isFinite(timestamp)) throw new Error('Falta X-ClinicSign-Timestamp');
  if (Math.abs(nowMs / 1000 - timestamp) > toleranceSeconds) throw new Error('Aviso demasiado antiguo (o reloj desfasado)');
  const expected = `v1=${await hmacHex(secret, `${timestamp}.${rawBody}`)}`;
  if (!constantTimeEqual(expected, signature)) throw new Error('Firma del webhook no válida');
  return JSON.parse(rawBody) as WebhookPayload;
}
