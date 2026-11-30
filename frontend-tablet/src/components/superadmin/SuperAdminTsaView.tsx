import React, { useEffect, useState } from 'react';
import { AlertTriangle, ArrowDown, ArrowUp, CheckCircle2, Clock, Loader2, Plus, ShieldCheck, Trash2, Upload, XCircle } from 'lucide-react';
import api from '../../lib/api';
import { apiErrorMessage } from '../../lib/api-error';
import { notify } from '../../lib/notify';
import {
  AUTH_LABEL, draftFromView, draftProblem, draftToInput, emptyDraft, fileToBase64, formatFingerprint, MAX_TSAS, moveDraft,
  secretKept, TSA_AUTH_TYPES, type TsaAuthType, type TsaConfigView, type TsaDraft, type TsaTestResult,
} from '../../lib/tsa-config';

const BASE = '/api/superadmin/tsa';
const input = 'w-full h-11 px-3 rounded-xl border border-brand-200 bg-surface-base text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-500';
const label = 'block text-sm font-medium text-text-secondary mb-1';
const formatDay = (iso?: string) => (iso ? new Date(iso).toLocaleDateString('es-ES') : '');

/**
 * T-03.7c (ADR-0017): pantalla «Sello de tiempo» de SuperAdmin. TSA de toda la instalación en orden de preferencia
 * (principal y respaldo), con su autenticación, «Probar conexión» y las raíces de confianza confirmadas.
 */
export const SuperAdminTsaView: React.FC = () => {
  const [config, setConfig] = useState<TsaConfigView | null>(null);
  const [drafts, setDrafts] = useState<TsaDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, TsaTestResult>>({});
  // Si la carga falla, se ofrece reintentar en lugar de dejar el indicador de carga para siempre
  const [loadFailed, setLoadFailed] = useState(false);

  const apply = (view: TsaConfigView) => {
    setConfig(view);
    setDrafts(view.tsas.map(draftFromView));
  };

  const load = () => {
    setLoadFailed(false);
    api.get<TsaConfigView>(BASE)
      .then(res => apply(res.data))
      .catch(err => {
        setLoadFailed(true);
        notify.error(apiErrorMessage(err, 'No se pudo cargar la configuración de la TSA.'));
      });
  };

  useEffect(load, []);

  const update = (key: string, patch: Partial<TsaDraft>) =>
    setDrafts(list => list.map(d => (d.key === key ? { ...d, ...patch } : d)));

  const save = async () => {
    if (!config) return;
    const problem = drafts.map(draftProblem).find(Boolean);
    if (problem) { notify.error(problem); return; }
    setSaving(true);
    try {
      const { data } = await api.put<TsaConfigView>(BASE, { tsas: drafts.map(draftToInput), version: config.version });
      apply(data);
      notify.success(data.tsas.length ? 'TSA guardadas. Los documentos sin sello de tiempo lo recibirán en breve.' : 'TSA eliminadas.');
    } catch (err) {
      notify.error(apiErrorMessage(err, 'No se pudo guardar la configuración de la TSA.'));
    } finally {
      setSaving(false);
    }
  };

  const test = async (draft: TsaDraft) => {
    const problem = draftProblem(draft);
    if (problem) { notify.error(problem); return; }
    setTesting(draft.key);
    try {
      const { data } = await api.post<TsaTestResult>(`${BASE}/test`, draftToInput(draft));
      setResults(r => ({ ...r, [draft.key]: data }));
    } catch (err) {
      notify.error(apiErrorMessage(err, 'No se pudo probar la TSA.'));
    } finally {
      setTesting(null);
    }
  };

  const confirmRoot = async (pem: string, draftKey?: string) => {
    if (!config) return;
    try {
      const { data } = await api.post<TsaConfigView>(`${BASE}/roots`, { pem, version: config.version });
      setConfig(data);
      if (draftKey) setResults(r => ({ ...r, [draftKey]: { ...r[draftKey], rootConfirmed: true } }));
      notify.success('Raíz de confianza confirmada.');
    } catch (err) {
      notify.error(apiErrorMessage(err, 'No se pudo confirmar la raíz.'));
    }
  };

  const uploadRoot = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 16 * 1024) { notify.error('El archivo es demasiado grande para ser un certificado raíz.'); return; }
    await confirmRoot(await file.text());
  };

  const removeRoot = async (sha256: string) => {
    if (!config || !window.confirm('¿Retirar esta raíz de confianza? Los sellos de una TSA que dependa de ella dejarán de validarse.')) return;
    try {
      const { data } = await api.delete<TsaConfigView>(`${BASE}/roots/${sha256}`, { params: { version: config.version } });
      setConfig(data);
    } catch (err) {
      notify.error(apiErrorMessage(err, 'No se pudo retirar la raíz.'));
    }
  };

  if (!config && loadFailed) {
    return (
      <div className="flex flex-col items-center gap-4 py-12 text-text-secondary">
        <p>No se pudo cargar la configuración de la TSA.</p>
        <button type="button" onClick={load} className="h-11 px-4 rounded-xl border border-brand-200 bg-surface-base text-brand-600 font-medium">
          Reintentar
        </button>
      </div>
    );
  }

  if (!config) {
    return <div className="flex justify-center py-12"><Loader2 className="animate-spin text-brand-500" size={32} /></div>;
  }

  const unsaved = JSON.stringify(drafts.map(draftToInput)) !== JSON.stringify(config.tsas.map(t => draftToInput(draftFromView(t))));

  return (
    <div className="p-8 max-w-5xl mx-auto h-full overflow-y-auto space-y-8">
      <div>
        <h1 className="text-3xl font-bold text-text-primary flex items-center gap-3"><Clock size={28} /> Sello de tiempo</h1>
        <p className="text-text-secondary mt-1">
          Servicio de sellado de tiempo (TSA) de toda la instalación. La primera es la principal; las demás, de respaldo, en orden.
        </p>
      </div>

      {config.tsas.length === 0 && (
        <div role="status" className="flex gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-amber-900 text-sm">
          <AlertTriangle size={20} className="shrink-0 mt-0.5" />
          <p>
            No hay ninguna TSA configurada en esta pantalla. Si el motor tampoco tiene una (ENABLE_TSA/TSA_URLS), los documentos se
            sellan <strong>sin sello de tiempo</strong>, con la hora del servidor. Al configurarla, esos documentos reciben un sello de
            tiempo posterior, que prueba que existían en esa fecha pero no la hora de la firma.
          </p>
        </div>
      )}

      <section className="space-y-4">
        {drafts.map((draft, index) => (
          <TsaCard
            key={draft.key}
            draft={draft}
            index={index}
            total={drafts.length}
            result={results[draft.key]}
            testing={testing === draft.key}
            onChange={patch => update(draft.key, patch)}
            onMove={delta => setDrafts(list => moveDraft(list, index, delta))}
            onRemove={() => setDrafts(list => list.filter(d => d.key !== draft.key))}
            onTest={() => void test(draft)}
            onConfirmRoot={pem => void confirmRoot(pem, draft.key)}
          />
        ))}
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => setDrafts(list => [...list, emptyDraft()])}
            disabled={drafts.length >= MAX_TSAS}
            className="h-11 px-4 rounded-xl border border-brand-200 bg-surface-base text-brand-600 font-medium flex items-center gap-2 disabled:opacity-50"
          >
            <Plus size={18} /> Añadir TSA
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || !unsaved}
            className="h-12 px-6 rounded-xl bg-brand-500 hover:bg-brand-600 text-white font-semibold flex items-center gap-2 disabled:opacity-50"
          >
            {saving && <Loader2 size={18} className="animate-spin" />} Guardar cambios
          </button>
        </div>
        <p className="text-xs text-text-secondary">
          Compruebe en la lista de confianza de la UE (EUTL) que el servicio del prestador es un sello de tiempo cualificado: el software no lo puede comprobar.
          Los cambios tardan hasta 30 segundos en aplicarse.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-text-primary flex items-center gap-2"><ShieldCheck size={22} /> Raíces de confianza</h2>
        <p className="text-sm text-text-secondary">
          Certificados raíz de los prestadores. Son necesarios para que cada documento incluya la información de validación de la TSA
          (PAdES B-LT). Confírmela tras «Probar conexión» cotejando la huella con la que publica el prestador, o suba su certificado raíz (PEM).
        </p>
        {config.roots.length === 0 ? (
          <p className="text-sm text-text-secondary italic">No hay raíces confirmadas.</p>
        ) : (
          <ul className="divide-y divide-brand-100 rounded-2xl border border-brand-200 bg-surface-base">
            {config.roots.map(root => (
              <li key={root.sha256} className="p-4 flex items-start justify-between gap-4">
                <div className="text-sm min-w-0">
                  <div className="font-medium text-text-primary break-words">{root.subject}</div>
                  <div className="font-mono text-xs text-text-secondary break-all">SHA-256 {formatFingerprint(root.sha256)}</div>
                  <div className="text-xs text-text-secondary">Caduca el {formatDay(root.notAfter)}</div>
                </div>
                <button type="button" onClick={() => void removeRoot(root.sha256)} className="h-11 w-11 shrink-0 flex items-center justify-center rounded-xl text-text-neutral hover:text-status-error hover:bg-red-50" title="Retirar raíz">
                  <Trash2 size={18} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <label className="inline-flex h-11 px-4 rounded-xl border border-brand-200 bg-surface-base text-brand-600 font-medium items-center gap-2 cursor-pointer">
          <Upload size={18} /> Subir raíz (PEM)
          <input type="file" accept=".pem,.crt,.cer" className="hidden" onChange={e => { void uploadRoot(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
      </section>
    </div>
  );
};

interface TsaCardProps {
  draft: TsaDraft;
  index: number;
  total: number;
  result?: TsaTestResult;
  testing: boolean;
  onChange: (patch: Partial<TsaDraft>) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
  onTest: () => void;
  onConfirmRoot: (pem: string) => void;
}

const TsaCard: React.FC<TsaCardProps> = ({ draft, index, total, result, testing, onChange, onMove, onRemove, onTest, onConfirmRoot }) => {
  const kept = (field: 'password' | 'headerValue' | 'clientCert') => secretKept(draft, field);
  const keepHint = 'Guardada: déjelo en blanco para conservarla';

  const pickCert = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 48 * 1024) { notify.error('El certificado de cliente es demasiado grande.'); return; }
    onChange({ clientCertP12: await fileToBase64(file), clientCertFileName: file.name });
  };

  return (
    <div className="rounded-2xl border border-brand-200 bg-surface-base p-5 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-brand-800 bg-brand-50 px-3 py-1 rounded-full">
          {index === 0 ? 'Principal' : `Respaldo ${index}`}
        </span>
        <div className="flex gap-1">
          <button type="button" onClick={() => onMove(-1)} disabled={index === 0} className="h-11 w-11 flex items-center justify-center rounded-xl hover:bg-brand-50 disabled:opacity-30" title="Subir"><ArrowUp size={18} /></button>
          <button type="button" onClick={() => onMove(1)} disabled={index === total - 1} className="h-11 w-11 flex items-center justify-center rounded-xl hover:bg-brand-50 disabled:opacity-30" title="Bajar"><ArrowDown size={18} /></button>
          <button type="button" onClick={onRemove} className="h-11 w-11 flex items-center justify-center rounded-xl text-text-neutral hover:text-status-error hover:bg-red-50" title="Quitar"><Trash2 size={18} /></button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="md:col-span-2">
          <label className={label} htmlFor={`${draft.key}-url`}>URL de la TSA (RFC 3161)</label>
          <input id={`${draft.key}-url`} className={input} value={draft.url} onChange={e => onChange({ url: e.target.value })} placeholder="https://tsa.prestador.es/tsa" autoComplete="off" />
        </div>
        <div>
          <label className={label} htmlFor={`${draft.key}-auth`}>Autenticación</label>
          <select id={`${draft.key}-auth`} className={input} value={draft.auth} onChange={e => onChange({ auth: e.target.value as TsaAuthType })}>
            {TSA_AUTH_TYPES.map(a => <option key={a} value={a}>{AUTH_LABEL[a]}</option>)}
          </select>
        </div>
      </div>

      {draft.auth === 'basic' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className={label} htmlFor={`${draft.key}-user`}>Usuario</label>
            <input id={`${draft.key}-user`} className={input} value={draft.username} onChange={e => onChange({ username: e.target.value })} autoComplete="off" />
          </div>
          <div>
            <label className={label} htmlFor={`${draft.key}-pass`}>Contraseña</label>
            <input id={`${draft.key}-pass`} type="password" className={input} value={draft.password} onChange={e => onChange({ password: e.target.value })} placeholder={kept('password') ? keepHint : ''} autoComplete="new-password" />
          </div>
        </div>
      )}

      {draft.auth === 'header' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className={label} htmlFor={`${draft.key}-hname`}>Nombre de la cabecera</label>
            <input id={`${draft.key}-hname`} className={input} value={draft.headerName} onChange={e => onChange({ headerName: e.target.value })} placeholder="Authorization o X-Api-Key" autoComplete="off" />
          </div>
          <div>
            <label className={label} htmlFor={`${draft.key}-hvalue`}>Valor (token)</label>
            <input id={`${draft.key}-hvalue`} type="password" className={input} value={draft.headerValue} onChange={e => onChange({ headerValue: e.target.value })} placeholder={kept('headerValue') ? keepHint : 'Bearer …'} autoComplete="new-password" />
          </div>
        </div>
      )}

      {draft.auth === 'client_cert' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <span className={label}>Certificado de cliente (.p12 / .pfx)</span>
            <label className="flex h-11 px-3 rounded-xl border border-brand-200 bg-surface-base items-center gap-2 cursor-pointer text-sm text-text-secondary">
              <Upload size={16} />
              <span className="truncate">{draft.clientCertFileName || (kept('clientCert') ? 'Guardado: elija otro para sustituirlo' : 'Elegir archivo')}</span>
              <input type="file" accept=".p12,.pfx" className="hidden" onChange={e => { void pickCert(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
          </div>
          <div>
            <label className={label} htmlFor={`${draft.key}-p12pass`}>Contraseña del certificado</label>
            <input id={`${draft.key}-p12pass`} type="password" className={input} value={draft.clientCertPassword} onChange={e => onChange({ clientCertPassword: e.target.value })} placeholder={kept('clientCert') ? keepHint : ''} autoComplete="new-password" />
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={onTest} disabled={testing} className="h-11 px-4 rounded-xl border border-brand-200 bg-brand-50 text-brand-800 font-medium flex items-center gap-2 disabled:opacity-50">
          {testing ? <Loader2 size={18} className="animate-spin" /> : <ShieldCheck size={18} />} Probar conexión
        </button>
        <span className="text-xs text-text-secondary">Prueba lo que está escrito, sin guardarlo.</span>
      </div>

      {result && <TestResult result={result} onConfirmRoot={onConfirmRoot} />}
    </div>
  );
};

const TestResult: React.FC<{ result: TsaTestResult; onConfirmRoot: (pem: string) => void }> = ({ result, onConfirmRoot }) => {
  if (!result.ok) {
    return (
      <div role="alert" className="flex gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
        <XCircle size={18} className="shrink-0 mt-0.5" /> <span>{result.error ?? 'La TSA no respondió.'}</span>
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-900 space-y-2">
      <div className="flex gap-2 font-medium"><CheckCircle2 size={18} className="shrink-0 mt-0.5" /> Sello de prueba recibido{result.genTime ? ` (${new Date(result.genTime).toLocaleString('es-ES')})` : ''}.</div>
      {result.tsaCertificate && (
        <div>
          Certificado de la TSA: <strong>{result.tsaCertificate.subject}</strong>, emitido por {result.tsaCertificate.issuer}, caduca el {formatDay(result.tsaCertificate.notAfter)}.
        </div>
      )}
      {result.trusted && result.root ? (
        <div className="space-y-2">
          <div>
            La cadena llega a la raíz <strong>{result.root.subject}</strong>.
            <div className="font-mono text-xs break-all">SHA-256 {formatFingerprint(result.root.sha256)}</div>
          </div>
          {result.rootConfirmed ? (
            <div className="flex items-center gap-2 text-green-800"><CheckCircle2 size={16} /> Raíz confirmada.</div>
          ) : (
            <div className="flex flex-wrap items-center gap-3 text-amber-900">
              <span>Coteje la huella con la que publica el prestador antes de confirmarla.</span>
              {result.root.pem && (
                <button type="button" onClick={() => onConfirmRoot(result.root!.pem!)} className="h-11 px-4 rounded-xl bg-brand-500 hover:bg-brand-600 text-white font-semibold">
                  Confirmar esta raíz
                </button>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="flex gap-2 text-amber-900">
          <AlertTriangle size={16} className="shrink-0 mt-0.5" />
          <span>No se pudo cerrar la cadena hasta una raíz de confianza{result.reason ? `: ${result.reason}` : '.'} Suba el certificado raíz del prestador (PEM).</span>
        </div>
      )}
    </div>
  );
};
