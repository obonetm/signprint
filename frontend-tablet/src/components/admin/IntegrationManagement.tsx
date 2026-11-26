import { useState, useEffect } from 'react';
import { Printer, Check } from 'lucide-react';
import api from '../../lib/api';
import { AgentKeySettings } from './AgentKeySettings';
import { BiometricCustodySettings } from './BiometricCustodySettings';
import { ApiIntegrationSettings } from './ApiIntegrationSettings';
import { notify } from '../../lib/notify';

export function IntegrationManagement() {
  const [printerName, setPrinterName] = useState('');
  const [integrationsSaved, setIntegrationsSaved] = useState(false);

  useEffect(() => {
    api.get('/api/settings')
      .then(res => {
        if (res.data) {
          // La API devuelve { value, version }
          if (res.data.printer_name?.value) setPrinterName(res.data.printer_name.value);
        }
      })
      .catch(err => {
        console.error('[IntegrationManagement] Error al cargar configuración:', err);
      });
  }, []);

  const handleSaveIntegrations = async () => {
    try {
      await api.put('/api/settings/printer_name', { value: printerName });
      setIntegrationsSaved(true);
      setTimeout(() => setIntegrationsSaved(false), 3000);
    } catch (err) {
      console.error('Error saving integrations:', err);
      notify.error('Error al guardar integraciones');
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <AgentKeySettings />
      <BiometricCustodySettings />
      <ApiIntegrationSettings />

      {/* IMPRESORA (el envío por email está desactivado de momento) */}
      <div className="bg-surface-card dark:bg-surface-dark-elevated rounded-xl border border-hairline dark:border-hairline/30 p-8 md:p-10 transition-all duration-200">
        <div className="max-w-4xl">
          <div className="flex items-center gap-4 mb-8">
            <div className="w-12 h-12 rounded-full bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <Printer size={24} />
            </div>
            <div>
              <h3 className="text-xl font-semibold text-ink dark:text-white">Impresora Principal</h3>
              <p className="text-sm text-text-secondary">Impresora por defecto del departamento (Protocolo CUPS o JetDirect)</p>
            </div>
          </div>

          <div>
            <label className="block text-sm font-semibold text-text-primary dark:text-white mb-2">Nombre CUPS o Dirección IP</label>
            <div className="flex items-center gap-3">
              <div className="p-3 bg-surface-bg dark:bg-surface-dark rounded-xl border border-hairline dark:border-hairline/20">
                <Printer size={24} className="text-text-secondary" />
              </div>
              <input type="text" value={printerName} onChange={e => setPrinterName(e.target.value)} placeholder="Impresora_Planta_1" className="flex-1 px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md outline-none text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500 transition-all" />
            </div>
          </div>

          {/* BOTON GUARDAR */}
          <div className="flex justify-end pt-8 mt-8 border-t border-hairline dark:border-hairline/30">
            <button onClick={handleSaveIntegrations} className="bg-brand-500 hover:bg-brand-600 text-white px-6 py-3 rounded-full font-semibold transition-all flex items-center justify-center gap-2 disabled:opacity-50">
              {integrationsSaved ? <><Check size={20} /> ¡Aplicado!</> : 'Guardar impresora'}
            </button>
          </div>
        </div>
      </div>
      
    </div>
  );
}
