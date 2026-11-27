import { useState, useEffect } from 'react';
import { Palette, Check } from 'lucide-react';
import api from '../../lib/api';
import { useTenant } from '../../contexts/TenantContext';
import { apiErrorMessage } from '../../lib/api-error';
import { loadGlobalSettings } from '../../hooks/useGlobalSettings';

export function TenantProfileManagement() {
  const { tenantId, setTenant } = useTenant();
  const [name, setName] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    api.get('/api/tenants/global-settings')
      .then(res => {
        if (res.data) {
          setName(res.data.global_center_name || '');
          setLogoUrl(res.data.global_logo_url || '');
        }
      })
      .catch(console.error);
  }, []);

  const handleSave = async () => {
    if (!name.trim()) {
      setErrorMsg('El nombre no puede estar vacío');
      return;
    }
    
    setIsSaving(true);
    setErrorMsg('');
    try {
      await api.put('/api/settings/tenant-profile', { name, logoUrl });
      void loadGlobalSettings(true).catch(() => undefined); // las demás pantallas ven el cambio
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
      if (tenantId) setTenant(tenantId, name);
    } catch (err: unknown) {
      console.error(err);
      setErrorMsg(apiErrorMessage(err, 'Error al guardar personalización'));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="bg-surface-card dark:bg-surface-dark-elevated rounded-xl border border-hairline dark:border-hairline/30 p-8 md:p-10 transition-all duration-200">
      <div className="max-w-2xl">
        <div className="flex items-center gap-4 mb-8">
          <div className="w-12 h-12 rounded-full bg-pink-100 dark:bg-pink-900/30 text-pink-600 dark:text-pink-400 flex items-center justify-center">
            <Palette size={24} />
          </div>
          <div>
            <h3 className="text-xl font-semibold text-ink dark:text-white">Personalización del Centro</h3>
            <p className="text-sm text-text-secondary">Nombre y logotipo de toda la plataforma. Solo los puede cambiar el IT del departamento por defecto o un SuperAdmin.</p>
          </div>
        </div>

        <div className="space-y-6">
          <div>
            <label className="block text-sm font-semibold text-text-primary dark:text-white mb-2">Nombre del Centro / Hospital</label>
            <input 
              type="text" 
              value={name} 
              onChange={e => setName(e.target.value)} 
              placeholder="Ej. Hospital General" 
              className="w-full px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md outline-none text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500 transition-all" 
            />
          </div>

          <div>
            <label className="block text-sm font-semibold text-text-primary dark:text-white mb-2">URL del Logotipo (Opcional)</label>
            <input 
              type="text" 
              value={logoUrl} 
              onChange={e => setLogoUrl(e.target.value)} 
              placeholder="https://ejemplo.com/logo.png" 
              className="w-full px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md outline-none text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500 transition-all" 
            />
            <p className="text-xs text-text-muted mt-2">Introduce la URL de una imagen para mostrarla en el menú lateral.</p>
          </div>
          
          {logoUrl && (
            <div className="mt-4 p-4 border border-hairline dark:border-hairline/20 rounded-xl bg-surface-bg dark:bg-surface-dark">
              <p className="text-xs font-semibold text-text-secondary mb-2">Previsualización:</p>
              <img src={logoUrl} alt="Logo preview" className="max-h-16 object-contain" onError={(e) => (e.currentTarget.style.display = 'none')} />
            </div>
          )}

          {errorMsg && (
            <p className="text-status-error text-sm">{errorMsg}</p>
          )}

          <div className="pt-4 mt-6 border-t border-hairline dark:border-hairline/30 flex justify-end">
            <button 
              onClick={handleSave} 
              disabled={isSaving}
              className="bg-brand-500 hover:bg-brand-600 text-white px-6 py-3 rounded-full font-semibold transition-all flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {saved ? <><Check size={20} /> Guardado</> : 'Guardar Apariencia'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
