import { useState, useEffect, useCallback } from 'react';
import { Lock, FileKey2, AlertTriangle } from 'lucide-react';
import api from '../../lib/api';
import { apiErrorMessage } from '../../lib/api-error';
import { PrivacyNoticeSettings } from './PrivacyNoticeSettings';
import { notify } from '../../lib/notify';
import { loadRequirePinSetting, REQUIRE_PIN_SIGNED_DOCS_SETTING } from '../../lib/signed-docs-pin';
import { sealCertificateNeedsAttention, sealCertificateText, type SealCertificateStatus } from '../../lib/seal-certificate';

interface GeneralSettingsTabProps {
  isAdmin: boolean;
  tenantName: string;
}


export function GeneralSettingsTab({ isAdmin, tenantName }: GeneralSettingsTabProps) {
  const [requirePinActions, setRequirePinActions] = useState(false);
  const [requirePinVersion, setRequirePinVersion] = useState<number | undefined>(undefined);
  const [requirePinSaving, setRequirePinSaving] = useState(false);
  const [certStatus, setCertStatus] = useState<SealCertificateStatus | null>(null);

  // ADR-0019: certificado de sello del hospital, en solo lectura (solo IT: el servidor responde 403 a otros roles)
  const loadCertStatus = useCallback(() => {
    api.get<SealCertificateStatus>('/api/certificate')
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
      notify.success(checked ? 'Se pedirá el PIN para ver documentos firmados' : 'Ya no se pedirá el PIN para ver documentos firmados');
    } catch (err: unknown) {
      notify.error(apiErrorMessage(err, 'No se pudo guardar el ajuste.'));
    } finally {
      setRequirePinSaving(false);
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
              Solicitar PIN al ver documentos firmados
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
              <h2 className="text-xl font-semibold text-ink">Certificado de sello del hospital</h2>
              <p className="text-sm text-text-secondary">Es el mismo para todos los departamentos y lo gestiona SuperAdmin</p>
            </div>
          </div>

          {certStatus && (
            <div
              data-testid="cert-expiry"
              className={`max-w-xl rounded-md border px-4 py-3 text-sm flex items-start gap-2 ${
                sealCertificateNeedsAttention(certStatus) || !certStatus.configured
                  ? 'border-status-error/40 bg-status-error/5 text-status-error'
                  : 'border-hairline text-text-secondary'
              }`}
            >
              {(sealCertificateNeedsAttention(certStatus) || !certStatus.configured) && <AlertTriangle size={16} className="mt-0.5 shrink-0" />}
              <span>{sealCertificateText(certStatus)}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
