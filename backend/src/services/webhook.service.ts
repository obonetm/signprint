import { runAsTenant } from '../lib/tenant-context';
import { forEachTenant, sum } from '../lib/tenant-jobs';
import type { Prisma } from '@prisma/client';
import { toJson } from '../lib/json-column';
import { runExclusive } from '../lib/redis';
import crypto from 'crypto';
import prisma from '../lib/prisma';
import { AppError } from '../errors';
import { logger } from '../lib/logger';
import { audit } from './audit.service';
import { encryptString, decryptString } from '../utils/crypto';
import { DOC_SELECT, toApiDocument } from './api-document';
import { DOCUMENT_STATUS } from '../constants';
import { config } from '../config-schema';

/**
 * D2 · Webhooks firmados: avisan al HIS (u otro sistema) de cada cambio de estado de un documento.
 *
 * - Firma: X-ClinicSign-Signature: v1=HMAC-SHA256(secreto, `${timestamp}.${cuerpo}`), con X-ClinicSign-Timestamp.
 * - Cola persistente (WebhookDelivery): sobrevive a reinicios; reintentos con espera exponencial
 *   (8 intentos en unas 24 h); cada intento queda registrado para IT.
 * - Destinos: solo hosts de WEBHOOK_ALLOWED_HOSTS (lista separada por comas; admite *.dominio). Sin lista,
 *   no se pueden crear webhooks: respeta la política de salida de red del hospital (guía de IT §2).
 *   HTTPS obligatorio salvo WEBHOOK_ALLOW_HTTP=true (red interna sin TLS). Nunca se siguen redirecciones.
 * - El cuerpo es el documento público de la API v1: sin datos del paciente.
 */

export const WEBHOOK_EVENTS = [
  'document.created',
  'document.locked',
  'document.completed',
  'document.consent_rejected',
  'document.consent_revoked',
  'document.cancelled',
  'document.expired',
] as const;
export type WebhookEvent = typeof WEBHOOK_EVENTS[number];

const MAX_WEBHOOKS = 10;
const SECRET_CONTEXT = 'webhook-secret';
const DELIVERY_TIMEOUT_MS = 10_000;
/** Esperas entre intentos: 1 min, 5 min, 15 min, 1 h, 3 h, 6 h, 12 h → 8 intentos en ~22 h. */
const BACKOFF_MS = [60_000, 300_000, 900_000, 3_600_000, 10_800_000, 21_600_000, 43_200_000];
export const MAX_ATTEMPTS = BACKOFF_MS.length + 1;
const BATCH = 20;
const MAX_ERROR = 300;

function allowedHosts(): string[] {
  return config.webhookAllowedHosts;
}

export function isHostAllowed(host: string, list = allowedHosts()): boolean {
  const h = host.toLowerCase();
  return list.some(rule => rule.startsWith('*.') ? h.endsWith(rule.slice(1)) && h.length > rule.length - 1 : h === rule);
}

export function validateWebhookUrl(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 500) throw new AppError('URL no válida.', 400, 'INVALID_URL');
  let url: URL;
  try { url = new URL(raw); } catch { throw new AppError('URL no válida.', 400, 'INVALID_URL'); }
  const httpAllowed = config.webhookAllowHttp;
  if (url.protocol !== 'https:' && !(httpAllowed && url.protocol === 'http:')) {
    throw new AppError('El webhook debe usar HTTPS (o WEBHOOK_ALLOW_HTTP=true en una red interna).', 400, 'INVALID_URL');
  }
  if (url.username || url.password) throw new AppError('La URL no puede llevar usuario ni contraseña.', 400, 'INVALID_URL');
  const list = allowedHosts();
  if (list.length === 0) {
    throw new AppError('No hay destinos permitidos: IT debe definir WEBHOOK_ALLOWED_HOSTS en el servidor.', 400, 'WEBHOOK_HOSTS_NOT_CONFIGURED');
  }
  if (!isHostAllowed(url.hostname, list)) {
    throw new AppError(`El host ${url.hostname} no está en WEBHOOK_ALLOWED_HOSTS.`, 400, 'HOST_NOT_ALLOWED');
  }
  url.hash = '';
  return url.toString();
}

export function validateEvents(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new AppError(`Indique los eventos: ${WEBHOOK_EVENTS.join(', ')} o "*".`, 400, 'INVALID_EVENTS');
  if (raw.includes('*')) return ['*'];
  const bad = raw.filter(e => !(WEBHOOK_EVENTS as readonly unknown[]).includes(e));
  if (bad.length) throw new AppError(`Eventos desconocidos: ${bad.map(String).join(', ')}.`, 400, 'INVALID_EVENTS');
  return [...new Set(raw as string[])];
}

const toDto = (w: { id: string; url: string; events: string; active: boolean; createdBy: string; createdAt: Date }) => ({
  id: w.id, url: w.url, events: w.events.split(','), active: w.active, createdBy: w.createdBy, createdAt: w.createdAt,
});

export async function createWebhook(tenantId: string, operatorId: string, url: unknown, events: unknown) {
  const validUrl = validateWebhookUrl(url);
  const validEvents = validateEvents(events);
  if (await prisma.webhook.count({ where: { tenantId } }) >= MAX_WEBHOOKS) {
    throw new AppError(`Máximo ${MAX_WEBHOOKS} webhooks por departamento.`, 409, 'TOO_MANY_WEBHOOKS');
  }
  const secret = `whsec_${crypto.randomBytes(32).toString('base64url')}`;
  const created = await prisma.webhook.create({
    data: { tenantId, url: validUrl, events: validEvents.join(','), secretEnc: encryptString(secret, SECRET_CONTEXT), createdBy: operatorId },
  });
  await audit({ tenantId, eventType: 'WEBHOOK_CHANGED', operatorId, description: `Webhook creado hacia ${new URL(validUrl).host} (${validEvents.join(', ')}).` });
  return { webhook: toDto(created), secret };
}

export async function listWebhooks(tenantId: string) {
  return (await prisma.webhook.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' } })).map(toDto);
}

export async function setWebhookActive(tenantId: string, operatorId: string, id: string, active: boolean) {
  const hook = await prisma.webhook.findFirst({ where: { id, tenantId } });
  if (!hook) throw new AppError('Webhook no encontrado.', 404, 'WEBHOOK_NOT_FOUND');
  const updated = await prisma.webhook.update({ where: { id }, data: { active } });
  await audit({ tenantId, eventType: 'WEBHOOK_CHANGED', operatorId, description: `Webhook hacia ${new URL(hook.url).host} ${active ? 'activado' : 'desactivado'}.` });
  return toDto(updated);
}

export async function deleteWebhook(tenantId: string, operatorId: string, id: string) {
  const hook = await prisma.webhook.findFirst({ where: { id, tenantId } });
  if (!hook) throw new AppError('Webhook no encontrado.', 404, 'WEBHOOK_NOT_FOUND');
  await prisma.webhook.delete({ where: { id } });
  await audit({ tenantId, eventType: 'WEBHOOK_CHANGED', operatorId, description: `Webhook hacia ${new URL(hook.url).host} borrado.` });
}

/** Últimas entregas (para el panel de IT): sin el cuerpo, que ya está en la API. */
export async function listDeliveries(tenantId: string, limit = 50) {
  const rows = await prisma.webhookDelivery.findMany({
    where: { tenantId }, orderBy: { createdAt: 'desc' }, take: Math.min(Math.max(limit, 1), 200),
    select: { id: true, webhookId: true, event: true, status: true, attempts: true, nextAttemptAt: true, lastStatus: true, lastError: true, createdAt: true, deliveredAt: true, webhook: { select: { url: true } } },
  });
  return rows.map(({ webhook, ...r }) => ({ ...r, url: webhook.url }));
}

/** Firma de un envío (la misma que debe calcular el receptor). */
export function signPayload(secret: string, timestamp: number, body: string): string {
  return `v1=${crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

/** Encola el evento para los webhooks activos del departamento suscritos a él. */
async function enqueueEventUnscoped(tenantId: string, event: WebhookEvent, documentId: string): Promise<number> {
  const hooks = await prisma.webhook.findMany({ where: { tenantId, active: true }, select: { id: true, events: true } });
  const targets = hooks.filter(h => { const ev = h.events.split(','); return ev.includes('*') || ev.includes(event); });
  if (targets.length === 0) return 0;
  const doc = await prisma.document.findFirst({ where: { id: documentId, tenantId }, select: DOC_SELECT });
  if (!doc) return 0;
  const data = toApiDocument(doc);
  for (const hook of targets) {
    const id = crypto.randomUUID();
    const payload = JSON.stringify({ id, event, createdAt: new Date().toISOString(), data });
    await prisma.webhookDelivery.create({ data: { id, tenantId, webhookId: hook.id, event, payload: toJson(payload) } });
  }
  scheduleSoon();
  return targets.length;
}

/** Traduce los cambios que ya se emiten por Socket.io a eventos de webhook. Nunca lanza. */
export function onDocumentChange(tenantId: string, socketEvent: string, doc: { id: string; status: string }): void {
  const events: Array<[WebhookEvent, string]> = [];
  if (socketEvent === 'document:new') events.push(['document.created', doc.id]);
  else if (socketEvent === 'document:locked') events.push(['document.locked', doc.id]);
  else if (socketEvent === 'document:completed') events.push(['document.completed', doc.id]);
  else if (doc.status === DOCUMENT_STATUS.CANCELLED) events.push(['document.cancelled', doc.id]);
  else if (doc.status === DOCUMENT_STATUS.EXPIRED) events.push(['document.expired', doc.id]);
  if (events.length === 0) return;

  setImmediate(() => {
    void (async () => {
      if (socketEvent === 'document:completed') {
        // Eventos derivados de la firma: denegación (B4) o revocación (B5) del consentimiento
        const full = await prisma.document.findFirst({ where: { id: doc.id, tenantId }, select: { consentDecision: true, revokesDocumentId: true } });
        if (full?.consentDecision === 'REJECTED') events.push(['document.consent_rejected', doc.id]);
        if (full?.revokesDocumentId) events.push(['document.consent_revoked', full.revokesDocumentId]);
      }
      for (const [event, id] of events) await enqueueEvent(tenantId, event, id);
    })().catch(err => logger.error({ err }, '[Webhooks] No se pudo encolar el evento'));
  });
}

// ── Entrega ────────────────────────────────────────────────────────────────

let running = false;
let soonTimer: NodeJS.Timeout | null = null;
function scheduleSoon() {
  if (soonTimer) return;
  soonTimer = setTimeout(() => { soonTimer = null; void processQueue(); }, 500);
  soonTimer.unref?.();
}

async function deliver(delivery: { id: string; event: string; payload: Prisma.JsonValue; attempts: number; webhook: { url: string; secretEnc: string; active: boolean } }) {
  const timestamp = Math.floor(Date.now() / 1000);
  // jsonb no conserva el texto original: el cuerpo se serializa aquí, una vez, y es el mismo que se firma y se envía
  const body = JSON.stringify(delivery.payload);
  let status: number | null = null;
  let error: string | null = null;
  try {
    const secret = decryptString(delivery.webhook.secretEnc, SECRET_CONTEXT);
    // La lista de hosts puede haber cambiado desde que se creó el webhook
    if (!isHostAllowed(new URL(delivery.webhook.url).hostname)) throw new Error('host no permitido (WEBHOOK_ALLOWED_HOSTS)');
    const response = await fetch(delivery.webhook.url, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'ClinicSign-Webhooks/1',
        'X-ClinicSign-Event': delivery.event,
        'X-ClinicSign-Delivery': delivery.id,
        'X-ClinicSign-Timestamp': String(timestamp),
        'X-ClinicSign-Signature': signPayload(secret, timestamp, body),
      },
      body,
    });
    status = response.status;
    await response.body?.cancel().catch(() => {});
    if (status < 200 || status >= 300) error = `HTTP ${status}`;
  } catch (err) {
    error = err instanceof Error ? (err.name === 'TimeoutError' ? `sin respuesta en ${DELIVERY_TIMEOUT_MS / 1000} s` : err.message) : String(err);
  }

  const attempts = delivery.attempts + 1;
  if (!error) {
    await prisma.webhookDelivery.update({ where: { id: delivery.id }, data: { status: 'DELIVERED', attempts, lastStatus: status, lastError: null, deliveredAt: new Date() } });
    return;
  }
  const failed = attempts >= MAX_ATTEMPTS;
  await prisma.webhookDelivery.update({
    where: { id: delivery.id },
    data: {
      status: failed ? 'FAILED' : 'PENDING', attempts, lastStatus: status, lastError: error.slice(0, MAX_ERROR),
      nextAttemptAt: new Date(Date.now() + (BACKOFF_MS[attempts - 1] ?? 0)),
    },
  });
  if (failed) logger.warn({ deliveryId: delivery.id, event: delivery.event }, '[Webhooks] Entrega abandonada tras agotar los reintentos');
}

/** Envía las entregas pendientes de UN departamento que ya toca intentar (con su contexto: ADR-0011). */
async function processQueueForTenant(tenantId: string): Promise<number> {
  let sent = 0;
  try {
    for (;;) {
      const due = await prisma.webhookDelivery.findMany({
        where: { tenantId, status: 'PENDING', nextAttemptAt: { lte: new Date() } },
        orderBy: { nextAttemptAt: 'asc' }, take: BATCH,
        include: { webhook: { select: { url: true, secretEnc: true, active: true } } },
      });
      if (due.length === 0) break;
      for (const d of due) {
        if (!d.webhook.active) {
          await prisma.webhookDelivery.update({ where: { id: d.id }, data: { status: 'FAILED', lastError: 'webhook desactivado' } });
          continue;
        }
        await deliver(d);
        sent++;
      }
      if (due.length < BATCH) break;
    }
  } catch (err) {
    logger.error({ err, tenantId }, '[Webhooks] Error procesando la cola');
  }
  return sent;
}

/** Envía las entregas pendientes de todos los departamentos, uno a uno. Una sola ejecución a la vez. */
async function processQueueAllTenants(): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    return sum(await forEachTenant('trabajador de webhooks', t => processQueueForTenant(t.id)));
  } finally {
    running = false;
  }
}

let interval: NodeJS.Timeout | null = null;
/** Revisa la cola cada 30 s (reintentos y entregas que quedaron pendientes al reiniciar). */
export function startWebhookWorker(): void {
  if (interval) return;
  interval = setInterval(() => { void processQueue(); }, 30_000);
  interval.unref?.();
  void processQueue();
}

// T-02.6: con varias réplicas, solo una procesa la cola a la vez (cerrojo en Redis); si no, una entrega se enviaría dos veces.
// ADR-0011: departamento a departamento, cada uno con su contexto (no con el rol app_superadmin).
export const processQueue = async (): Promise<number> =>
  (await runExclusive('webhook-queue', 10 * 60_000, processQueueAllTenants)) ?? 0;

/** Con el contexto del departamento que recibe (RLS, ADR-0011), se llame desde donde se llame. */
export const enqueueEvent: typeof enqueueEventUnscoped = (tenantId, ...rest) => runAsTenant(tenantId, () => enqueueEventUnscoped(tenantId, ...rest));
