import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, FileKey2, Loader2, Upload } from 'lucide-react';
import api from '../../lib/api';
import { apiErrorMessage } from '../../lib/api-error';
import { notify } from '../../lib/notify';
import { sealCertificateNeedsAttention, sealCertificateText, type SealCertificateStatus } from '../../lib/seal-certificate';

const BASE = '/api/superadmin/seal-certificate';
const input = 'w-full h-11 px-3 rounded-xl border border-brand-200 bg-surface-base text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-500';
const label = 'block text-sm font-medium text-text-secondary mb-1';

/**
 * ADR-0018: pantalla «Certificado de sello» de SuperAdmin. Un único certificado (.p12/.pfx) para todo el hospital; el
 * servidor lo valida con el motor antes de guardarlo y lo guarda cifrado. Sustituye al anterior al subir uno nuevo.
 */
export const SuperAdminSealCertificateView: React.FC = () => {
  const [status, setStatus] = useState<SealCertificateStatus | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [uploading, setUploading] = useState(false);

  const load = useCallback(() => {
    api.get<SealCertificateStatus>(BASE)
      .then(res => setStatus(res.data))
      .catch(err => notify.error(apiErrorMessage(err, 'No se pudo cargar el certificado de sello.')));
  }, []);
  useEffect(load, [load]);

  const upload = async () => {
    if (!file || !password) return;
    setUploading(true);
    const form = new FormData();
    form.append('certificate', file);
    form.append('password', password);
    try {
      const { data } = await api.post<{ certificate: SealCertificateStatus }>(BASE, form, { headers: { 'Content-Type': 'multipart/form-data' } });
      setStatus(data.certificate);
      setFile(null);
      setPassword('');
      notify.success('Certificado validado y guardado. Se usa desde ahora en todos los departamentos.');
    } catch (err) {
      notify.error(apiErrorMessage(err, 'No se pudo guardar el certificado.'));
    } finally {
      setUploading(false);
    }
  };

  if (!status) {
    return <div className="flex justify-center py-12"><Loader2 className="animate-spin text-brand-500" size={32} /></div>;
  }

  const attention = !status.configured || sealCertificateNeedsAttention(status);
  return (
    <div className="p-8 max-w-3xl mx-auto h-full overflow-y-auto space-y-8">
      <div>
        <h1 className="text-3xl font-bold text-text-primary flex items-center gap-3"><FileKey2 size={28} /> Certificado de sello</h1>
        <p className="text-text-secondary mt-1">
          Certificado del hospital con el que se sellan (PAdES) los documentos firmados de todos los departamentos.
        </p>
      </div>

      <div
        role="status"
        data-testid="seal-certificate-status"
        className={`flex gap-3 rounded-2xl border p-4 text-sm ${attention ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-brand-200 bg-surface-base text-text-primary'}`}
      >
        {attention && <AlertTriangle size={20} className="shrink-0 mt-0.5" />}
        <div className="space-y-1">
          <p>{sealCertificateText(status)}</p>
          {status.issuer && <p className="text-text-secondary">Emisor: {status.issuer}</p>}
        </div>
      </div>

      <section className="space-y-4 rounded-2xl border border-brand-200 bg-surface-base p-6">
        <h2 className="text-lg font-semibold text-text-primary">{status.configured ? 'Sustituir el certificado' : 'Subir el certificado'}</h2>
        <div>
          <label className={label} htmlFor="seal-cert-file">Archivo (.p12 o .pfx)</label>
          <input id="seal-cert-file" type="file" accept=".p12,.pfx" onChange={e => setFile(e.target.files?.[0] ?? null)} className="text-sm text-text-secondary" />
        </div>
        <div>
          <label className={label} htmlFor="seal-cert-password">Contraseña del certificado</label>
          <input id="seal-cert-password" type="password" autoComplete="off" value={password} onChange={e => setPassword(e.target.value)} className={input} />
        </div>
        <button
          type="button"
          onClick={() => void upload()}
          disabled={uploading || !file || !password}
          className="inline-flex items-center gap-2 h-11 px-5 rounded-xl bg-brand-500 text-white font-semibold disabled:opacity-50"
        >
          {uploading ? <Loader2 size={18} className="animate-spin" /> : <Upload size={18} />}
          {uploading ? 'Validando…' : 'Validar y guardar'}
        </button>
      </section>
    </div>
  );
};
