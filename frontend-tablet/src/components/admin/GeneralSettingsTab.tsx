import { useState, useEffect, useCallback } from 'react';
import { Lock, FileKey2, AlertTriangle } from 'lucide-react';
import api from '../../lib/api';
import { apiErrorMessage } from '../../lib/api-error';
import { PrivacyNoticeSettings } from './PrivacyNoticeSettings';
import { notify } from '../../lib/notify';
import { loadRequirePinSetting, REQUIRE_PIN_SIGNED_DOCS_SETTING } from '../../lib/signed-docs-pin';

interface GeneralSettingsTabProps {
  isAdmin: boolean;
  tenantName: string;
}

interface CertificateStatus {
  configured: boolean;
  notAfter: string | null;
  daysRemaining: number | null;
  expiringSoon: boolean;
  expired: boolean;
}

export function GeneralSettingsTab({ isAdmin, tenantName }: GeneralSettingsTabProps) {
  const [requirePinActions, setRequirePinActions] = useState(false);
  const [requirePinVersion, setRequirePinVersion] = useState<number | undefined>(undefined);
  const [requirePinSaving, setRequirePinSaving] = useState(false);
  const [certFile, setCertFile] = useState<File | null>(null);
  const [certPass, setCertPass] = useState('');
  const [certUploading, setCertUploading] = useState(false);
  const [certMessage, setCertMessage] = useState({ text: '', isError: false });
  const [certStatus, setCertStatus] = useState<CertificateStatus | null>(null);

  // Caducidad del certificado del departamento (solo IT: el servidor responde 403 a otros roles)
  const loadCertStatus = useCallback(() => {
    api.get<CertificateStatus>('/api/certificate')
      .then((res) => setCertStatus(res.data))
      .catch(() => setCertStatus(null));
  }, []);

  useEffect(() => {
    if (isAdmin) loadCertStatus();
  }, [isAdmin, loadCertStatus]);

  // SEC-7: ajuste del departamento guardado y validado en el servidor (antes, una preferencia de cada tablet)
  useEffect(() => {
    loadRequirePinSetting()
      .then(s => { setRequirePinActions(s.enabled); setRequirePinVersion(s.version); })
      .catch(() => { /* sin datos: se muestra desactivado */ });
  }, [tenantName]);

  const handleTogglePinActions = async (checked: boolean) => {
    setRequirePinSaving(true);
    try {
      const { data } = await api.put<{ version: number }>(`/api/settings/${REQUIRE_PIN_SIGNED_DOCS_SETTING}`, { value: String(checked), version: requirePinVersion });
      setRequirePinActions(checked);
      setRequirePinVersion(data?.version);
      notify.success(checked ? 'Se pedirá el PIN para ver o eliminar documentos firmados' : 'Ya no se pedirá el PIN para ver o eliminar documentos firmados');
    } catch (err: unknown) {
      notify.error(apiErrorMessage(err, 'No se pudo guardar el ajuste.'));
    } finally {
      setRequirePinSaving(false);
    }
  };

  const handleUploadCert = async () => {
    if (!certFile || !certPass) {
      setCertMessage({ text: 'Por favor, selecciona el archivo y escribe la contraseña.', isError: true });
      return;
    }
    setCertUploading(true);
    setCertMessage({ text: '', isError: false });
    
    const formData = new FormData();
    formData.append('certificate', certFile);
    formData.append('password', certPass);

    try {
      const { data } = await api.post('/api/certificate', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      const cert = data?.certificate;
      const detail = cert
        ? ` Titular: ${cert.subject}. Caduca en ${cert.daysRemaining} días (${String(cert.notAfter).slice(0, 10)}).${cert.selfSigned ? ' Aviso: es un certificado autofirmado.' : ''}`
        : '';
      setCertMessage({ text: `Certificado validado y configurado.${detail}`, isError: false });
      setCertFile(null);
      setCertPass('');
      loadCertStatus();
    } catch (err: unknown) {
      setCertMessage({ text: apiErrorMessage(err, 'Error subiendo certificado.'), isError: true });
    } finally {
      setCertUploading(false);
    }
  };

  return (
    <div className="space-y-8 animate-[fadeIn_0.3s_ease-out]">
      <div className="bg-white rounded-xl border border-hairline p-8">
        <div className="flex items-center gap-4 mb-6">
          <div className="w-12 h-12 rounded-full bg-brand-500/10 text-brand-500 flex items-center justify-center">
            <Lock size={24} />
          </div>
          <div>
            <h2 className="text-xl font-semibold text-ink">Seguridad y Acceso</h2>
            <p className="text-sm text-text-secondary">Configura los requisitos de PIN de la aplicación</p>
          </div>
        </div>

        <div className="space-y-6 max-w-sm">
          <label className={`flex items-center gap-3 mb-2 ${isAdmin ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'}`}>
            <div className="relative">
              <input type="checkbox" className="sr-only" checked={requirePinActions} disabled={!isAdmin || requirePinSaving} onChange={(e) => void handleTogglePinActions(e.target.checked)} />
              <div className={`block w-10 h-6 rounded-full transition-colors ${requirePinActions ? 'bg-brand-500' : 'bg-gray-300'}`}></div>
              <div className={`dot absolute left-1 top-1 bg-white w-4 h-4 rounded-full transition-transform ${requirePinActions ? 'transform translate-x-4' : ''}`}></div>
            </div>
            <span className="text-sm font-medium text-text-primary">
              Solicitar PIN al ver o eliminar documentos firmados
            </span>
          </label>
          <p className="text-xs text-text-secondary">
            Se aplica a todas las tablets del departamento y lo comprueba el servidor.{!isAdmin && ' Solo IT puede cambiarlo.'}
          </p>
        </div>
      </div>

      {isAdmin && <PrivacyNoticeSettings />}

      {isAdmin && (
        <div className="bg-white rounded-xl border border-hairline p-8">
          <div className="flex items-center gap-4 mb-6">
            <div className="w-12 h-12 rounded-full bg-blue-500/10 text-blue-500 flex items-center justify-center">
              <FileKey2 size={24} />
            </div>
            <div>
              <h2 className="text-xl font-semibold text-ink">Certificado de Firma Digital</h2>
              <p className="text-sm text-text-secondary">Sube tu certificado .p12 para firmar documentos PAdES</p>
            </div>
          </div>

          {certStatus?.configured && (
            <div
              data-testid="cert-expiry"
              className={`mb-6 max-w-sm rounded-md border px-4 py-3 text-sm flex items-start gap-2 ${
                certStatus.expired || certStatus.expiringSoon
                  ? 'border-status-error/40 bg-status-error/5 text-status-error'
                  : 'border-hairline text-text-secondary'
              }`}
            >
              {(certStatus.expired || certStatus.expiringSoon) && <AlertTriangle size={16} className="mt-0.5 shrink-0" />}
              <span>
                {certStatus.notAfter === null
                  ? 'Certificado configurado. Caducidad desconocida: se comprobará en la revisión diaria o al volver a subirlo.'
                  : certStatus.expired
                    ? `El certificado CADUCÓ el ${certStatus.notAfter.slice(0, 10)}. No se puede firmar hasta subir uno nuevo.`
                    : `El certificado caduca el ${certStatus.notAfter.slice(0, 10)} (quedan ${certStatus.daysRemaining} días).${certStatus.expiringSoon ? ' Renuévelo cuanto antes.' : ''}`}
              </span>
            </div>
          )}

          <div className="space-y-4 max-w-sm">
            <div>
              <label className="block text-sm font-medium text-text-primary mb-2">Archivo de Certificado (.p12, .pfx)</label>
              <input 
                type="file" 
                accept=".p12,.pfx"
                onChange={(e) => setCertFile(e.target.files?.[0] || null)}
                className="w-full text-sm text-text-secondary file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-sm file:font-semibold file:bg-brand-500/10 file:text-brand-500 hover:file:bg-brand-500/20"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-text-primary mb-2">Contraseña del Certificado</label>
              <input 
                type="password" 
                value={certPass}
                onChange={(e) => setCertPass(e.target.value)}
                className="w-full px-4 py-3 bg-surface-bg border border-hairline rounded-md text-sm text-text-primary focus:ring-2 focus:ring-brand-500/12 focus:border-brand-500 outline-none transition-colors"
                placeholder="Introduce la contraseña"
              />
            </div>
            
            {certMessage.text && (
              <p className={`text-sm ${certMessage.isError ? 'text-status-error' : 'text-green-500'}`}>
                {certMessage.text}
              </p>
            )}

            <button
              onClick={handleUploadCert}
              disabled={certUploading || !certFile || !certPass}
              className="w-full bg-brand-500 hover:bg-brand-600 text-white px-6 py-3 rounded-full font-semibold transition-all flex items-center justify-center gap-2 disabled:opacity-50 mt-4"
            >
              {certUploading ? 'Subiendo...' : 'Guardar Certificado'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
