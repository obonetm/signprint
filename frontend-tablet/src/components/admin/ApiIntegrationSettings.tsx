import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, Plug, Trash2, Webhook as WebhookIcon } from 'lucide-react';
import api from '../../lib/api';
import { notify } from '../../lib/notify';

/**
 * D1/D2 · Integración con el HIS: claves de la API v1 y webhooks del departamento.
 * Las claves y los secretos de firma se muestran una sola vez; el servidor solo guarda su hash (o cifrado).
 */

const SCOPES = [
  { id: 'documents:create', label: 'Crear y cancelar documentos' },
  { id: 'documents:read', label: 'Consultar estado y descargar firmados' },
  { id: 'webhooks:manage', label: 'Gestionar webhooks' },
] as const;

const EVENTS = [
  { id: 'document.created', label: 'Recibido' },
  { id: 'document.locked', label: 'Abierto para firmar' },
  { id: 'document.completed', label: 'Firmado' },
  { id: 'document.consent_rejected', label: 'Consentimiento denegado' },
  { id: 'document.consent_revoked', label: 'Consentimiento revocado' },
  { id: 'document.cancelled', label: 'Cancelado' },
  { id: 'document.expired', label: 'Caducado' },
] as const;

interface ApiKeyRow { id: string; name: string; prefix: string; scopes: string[]; createdAt: string; lastUsedAt: string | null; revokedAt: string | null }
interface WebhookRow { id: string; url: string; events: string[]; active: boolean; createdAt: string }
interface DeliveryRow { id: string; event: string; status: string; attempts: number; lastStatus: number | null; lastError: string | null; createdAt: string; url: string }

const card = 'bg-surface-card dark:bg-surface-dark-elevated rounded-xl border border-hairline dark:border-hairline/30 p-8 md:p-10';
const input = 'w-full px-3 py-2 rounded-md border border-hairline dark:border-hairline/30 bg-surface-bg dark:bg-surface-dark text-sm';
const btn = 'px-4 py-2 rounded-md bg-brand-500 text-white text-sm font-semibold hover:opacity-90 disabled:opacity-50';
const fmt = (d: string | null) => (d ? new Date(d).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const errorOf = (err: unknown, fallback: string) =>
  (err as { response?: { data?: { error?: string } } })?.response?.data?.error || fallback;

function OneTimeSecret({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mb-4 p-4 rounded-md border border-status-warning/40 bg-status-warning/5">
      <p className="text-sm font-semibold mb-2">{label}: cópiela ahora, no se volverá a mostrar.</p>
      <div className="flex items-center gap-2">
        <code className="flex-1 break-all text-sm px-3 py-2 bg-surface-bg dark:bg-surface-dark rounded-md">{value}</code>
        <button onClick={() => { void navigator.clipboard.writeText(value).then(() => setCopied(true)).catch(() => setCopied(false)); }}
          className="p-2 rounded-md border border-hairline hover:bg-surface-strong" title="Copiar">
          {copied ? <Check size={18} /> : <Copy size={18} />}
        </button>
      </div>
    </div>
  );
}

export function ApiIntegrationSettings() {
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [hooks, setHooks] = useState<WebhookRow[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryRow[]>([]);
  const [keyName, setKeyName] = useState('');
  const [keyScopes, setKeyScopes] = useState<string[]>(['documents:create', 'documents:read']);
  const [hookUrl, setHookUrl] = useState('');
  const [hookEvents, setHookEvents] = useState<string[]>(['document.completed', 'document.consent_rejected', 'document.consent_revoked', 'document.expired']);
  const [secret, setSecret] = useState<{ value: string; label: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api.get<ApiKeyRow[]>('/api/settings/api-keys').then(r => setKeys(r.data)).catch(() => {});
    api.get<WebhookRow[]>('/api/settings/webhooks').then(r => setHooks(r.data)).catch(() => {});
    api.get<DeliveryRow[]>('/api/settings/webhook-deliveries?limit=20').then(r => setDeliveries(r.data)).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter(x => x !== id) : [...list, id]);

  const createKey = async () => {
    setBusy(true);
    try {
      const { data } = await api.post<{ key: string }>('/api/settings/api-keys', { name: keyName, scopes: keyScopes });
      setSecret({ value: data.key, label: `Clave «${keyName}»` });
      setKeyName('');
      load();
    } catch (err) {
      notify.error(errorOf(err, 'No se pudo crear la clave'));
    } finally {
      setBusy(false);
    }
  };

  const revokeKey = async (k: ApiKeyRow) => {
    if (!window.confirm(`¿Revocar la clave «${k.name}»? El sistema que la use dejará de tener acceso inmediatamente.`)) return;
    try { await api.delete(`/api/settings/api-keys/${k.id}`); load(); } catch (err) { notify.error(errorOf(err, 'No se pudo revocar la clave')); }
  };

  const createHook = async () => {
    setBusy(true);
    try {
      const { data } = await api.post<{ secret: string }>('/api/settings/webhooks', { url: hookUrl, events: hookEvents });
      setSecret({ value: data.secret, label: 'Secreto de firma del webhook' });
      setHookUrl('');
      load();
    } catch (err) {
      notify.error(errorOf(err, 'No se pudo crear el webhook'));
    } finally {
      setBusy(false);
    }
  };

  const setActive = async (h: WebhookRow, active: boolean) => {
    try { await api.patch(`/api/settings/webhooks/${h.id}`, { active }); load(); } catch (err) { notify.error(errorOf(err, 'No se pudo cambiar el webhook')); }
  };
  const removeHook = async (h: WebhookRow) => {
    if (!window.confirm(`¿Borrar el webhook hacia ${h.url}? También se borra su registro de entregas.`)) return;
    try { await api.delete(`/api/settings/webhooks/${h.id}`); load(); } catch (err) { notify.error(errorOf(err, 'No se pudo borrar el webhook')); }
  };

  return (
    <div className={card}>
      <div className="max-w-4xl space-y-8">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-full bg-sky-100 dark:bg-sky-900/30 text-sky-600 dark:text-sky-400 flex items-center justify-center"><Plug size={24} /></div>
          <div>
            <h3 className="text-xl font-semibold text-ink dark:text-white">API para el HIS y webhooks</h3>
            <p className="text-sm text-text-secondary">
              Otros sistemas del hospital pueden crear documentos, consultar su estado y descargar los firmados con una clave de este departamento.
              Especificación: <a className="underline" href="/api/v1/openapi.json" target="_blank" rel="noreferrer">/api/v1/openapi.json</a>.
            </p>
          </div>
        </div>

        {secret && <OneTimeSecret value={secret.value} label={secret.label} />}

        <section className="space-y-3">
          <h4 className="font-semibold text-ink dark:text-white">Claves de API</h4>
          <div className="grid gap-3 md:grid-cols-[1fr_auto] items-start">
            <input id="api-key-name" className={input} placeholder="Nombre (p. ej. HIS de admisiones)" value={keyName} maxLength={80} onChange={e => setKeyName(e.target.value)} />
            <button id="btn-create-api-key" className={btn} disabled={busy || !keyName.trim() || keyScopes.length === 0} onClick={() => { void createKey(); }}>Crear clave</button>
          </div>
          <div className="flex flex-wrap gap-4 text-sm">
            {SCOPES.map(s => (
              <label key={s.id} className="inline-flex items-center gap-2">
                <input type="checkbox" checked={keyScopes.includes(s.id)} onChange={() => setKeyScopes(l => toggle(l, s.id))} />{s.label}
              </label>
            ))}
          </div>
          {keys.length > 0 && (
            <table className="w-full text-sm">
              <thead><tr className="text-left text-text-secondary"><th className="py-1">Nombre</th><th>Clave</th><th>Permisos</th><th>Último uso</th><th /></tr></thead>
              <tbody>
                {keys.map(k => (
                  <tr key={k.id} className={`border-t border-hairline dark:border-hairline/30 ${k.revokedAt ? 'opacity-50' : ''}`}>
                    <td className="py-2">{k.name}</td>
                    <td><code>{k.prefix}_…</code></td>
                    <td>{k.scopes.join(', ')}</td>
                    <td>{fmt(k.lastUsedAt)}</td>
                    <td className="text-right">
                      {k.revokedAt ? `Revocada ${fmt(k.revokedAt)}` : <button className="text-red-600 hover:underline" onClick={() => { void revokeKey(k); }}>Revocar</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="space-y-3">
          <h4 className="font-semibold text-ink dark:text-white inline-flex items-center gap-2"><WebhookIcon size={18} />Webhooks</h4>
          <p className="text-sm text-text-secondary">
            Avisos firmados (HMAC-SHA256) a cada cambio de estado. Solo se admiten destinos de la lista <code>WEBHOOK_ALLOWED_HOSTS</code> del servidor.
          </p>
          <div className="grid gap-3 md:grid-cols-[1fr_auto] items-start">
            <input id="webhook-url" className={input} placeholder="https://his.hospital.local/firmas" value={hookUrl} onChange={e => setHookUrl(e.target.value)} />
            <button className={btn} disabled={busy || !hookUrl.trim() || hookEvents.length === 0} onClick={() => { void createHook(); }}>Añadir webhook</button>
          </div>
          <div className="flex flex-wrap gap-4 text-sm">
            {EVENTS.map(ev => (
              <label key={ev.id} className="inline-flex items-center gap-2">
                <input type="checkbox" checked={hookEvents.includes(ev.id)} onChange={() => setHookEvents(l => toggle(l, ev.id))} />{ev.label}
              </label>
            ))}
          </div>
          {hooks.map(h => (
            <div key={h.id} className="flex items-center gap-3 text-sm border-t border-hairline dark:border-hairline/30 pt-2">
              <span className={`flex-1 break-all ${h.active ? '' : 'opacity-50'}`}>{h.url} · {h.events.join(', ')}</span>
              <button className="hover:underline" onClick={() => { void setActive(h, !h.active); }}>{h.active ? 'Desactivar' : 'Activar'}</button>
              <button className="text-red-600" title="Borrar" onClick={() => { void removeHook(h); }}><Trash2 size={16} /></button>
            </div>
          ))}
          {deliveries.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer text-text-secondary">Últimas entregas</summary>
              <table className="w-full mt-2">
                <tbody>
                  {deliveries.map(d => (
                    <tr key={d.id} className="border-t border-hairline dark:border-hairline/30">
                      <td className="py-1">{fmt(d.createdAt)}</td>
                      <td>{d.event}</td>
                      <td className={d.status === 'DELIVERED' ? 'text-emerald-600' : d.status === 'FAILED' ? 'text-red-600' : 'text-amber-600'}>{d.status}</td>
                      <td>{d.attempts} intento(s){d.lastError ? ` · ${d.lastError}` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
        </section>
      </div>
    </div>
  );
}
