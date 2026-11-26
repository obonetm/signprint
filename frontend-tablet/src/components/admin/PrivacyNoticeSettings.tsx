import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import api from '../../lib/api';
import { apiErrorMessage } from '../../lib/api-error';
import { notify } from '../../lib/notify';
import { PRIVACY_NOTICE_SETTING } from '../../features/signatures/hooks/usePrivacyNotice';

export const PRIVACY_NOTICE_MAX = 2000;

/** Texto de partida (docs/EIPD_FIRMA_BIOMETRICA.md, 2.5). El DPO debe completarlo antes de usarlo. */
export const PRIVACY_NOTICE_DRAFT =
  'Al firmar en esta tablet se registran la imagen de su firma y la forma en que firma (velocidad, presión, inclinación). ' +
  'Estos datos se cifran en el momento y solo pueden consultarse, con garantías y por personas autorizadas, si fuera necesario ' +
  'acreditar la autenticidad de la firma. Responsable: [hospital]. Más información y ejercicio de derechos: [enlace / punto de atención].';

/**
 * F7 · Texto informativo (RGPD art. 13) que la tablet muestra antes de firmar. Lo redacta el DPO; la versión
 * vigente se copia en la hoja de evidencias de cada firma.
 */
export function PrivacyNoticeSettings() {
  const [text, setText] = useState('');
  const [version, setVersion] = useState<number | undefined>(undefined);
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get<Record<string, { value: string; version: number }>>('/api/settings')
      .then(res => {
        const entry = res.data?.[PRIVACY_NOTICE_SETTING];
        if (entry) {
          setText(entry.value);
          setSaved(entry.value);
          setVersion(entry.version);
        }
      })
      .catch(() => { /* sin datos: el formulario queda vacío */ });
  }, []);

  const handleSave = async () => {
    setBusy(true);
    try {
      const { data } = await api.put<{ version: number }>(`/api/settings/${PRIVACY_NOTICE_SETTING}`, { value: text, version });
      setVersion(data?.version);
      setSaved(text);
      notify.success(text.trim() ? 'Texto informativo guardado' : 'Texto informativo retirado');
    } catch (err) {
      notify.error(apiErrorMessage(err, 'No se pudo guardar el texto informativo.'));
    } finally {
      setBusy(false);
    }
  };

  const hasPlaceholders = /\[(hospital|enlace)/i.test(text);

  return (
    <div className="bg-white dark:bg-surface-dark-elevated rounded-xl border border-hairline dark:border-hairline/30 p-8">
      <div className="flex items-center gap-4 mb-6">
        <div className="w-12 h-12 rounded-full bg-emerald-500/10 text-emerald-600 flex items-center justify-center">
          <ShieldCheck size={24} />
        </div>
        <div>
          <h2 className="text-xl font-semibold text-ink dark:text-white">Información al paciente antes de firmar</h2>
          <p className="text-sm text-text-secondary">
            Texto de protección de datos (RGPD art. 13) que verá el firmante en la tablet. Lo debe redactar o validar el DPO.
            {!saved.trim() && ' Ahora no se muestra ningún texto.'}
          </p>
        </div>
      </div>

      <div className="space-y-3 max-w-2xl">
        <textarea
          id="privacy-notice-setting"
          value={text}
          onChange={e => setText(e.target.value)}
          maxLength={PRIVACY_NOTICE_MAX}
          rows={6}
          className="w-full px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md text-sm text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500 outline-none"
        />
        <div className="flex items-center justify-between text-xs text-text-neutral">
          <span>{text.length}/{PRIVACY_NOTICE_MAX}</span>
          {!text.trim() && (
            <button onClick={() => setText(PRIVACY_NOTICE_DRAFT)} className="font-semibold text-brand-500 hover:underline">
              Usar texto de partida
            </button>
          )}
        </div>
        {hasPlaceholders && (
          <p className="text-xs text-amber-600">Complete los campos entre corchetes antes de guardar.</p>
        )}
        <p className="text-xs text-text-neutral">
          Cada firma guarda en su hoja de evidencias el texto vigente y si la tablet lo mostró. Las tablets lo reciben al abrir un documento.
        </p>
        <button
          onClick={() => { void handleSave(); }}
          disabled={busy || text === saved || hasPlaceholders}
          className="bg-brand-500 hover:bg-brand-600 text-white px-6 py-3 rounded-full font-semibold transition-all disabled:opacity-50"
        >
          Guardar texto informativo
        </button>
      </div>
    </div>
  );
}
