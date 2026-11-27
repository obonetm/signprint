import { useCallback, useEffect, useState } from 'react';
import { MonitorSmartphone } from 'lucide-react';
import api from '../../lib/api';
import { notify } from '../../lib/notify';

/**
 * C1 · Inventario de dispositivos: las tablets aparecen solas al conectarse; IT les pone nombre y nº de serie
 * (salen en la hoja de evidencias), y puede bloquear una tablet perdida o darla de baja. Pads y puestos se
 * registran a mano y un pad se empareja con su puesto.
 */

interface Device {
  id: string; kind: 'TABLET' | 'PAD' | 'STATION'; label: string | null; manufacturer: string | null; model: string | null;
  serialNumber: string | null; pairedWithId: string | null; status: 'ACTIVE' | 'BLOCKED' | 'RETIRED'; lastSeenAt: string | null; userAgent: string | null;
}
const KIND = { TABLET: 'Tablet', PAD: 'Pad de firma', STATION: 'Puesto' } as const;
const STATUS = { ACTIVE: 'Activo', BLOCKED: 'Bloqueado', RETIRED: 'Baja' } as const;
const errorOf = (err: unknown, fallback: string) =>
  (err as { response?: { data?: { error?: string } } })?.response?.data?.error || fallback;
const cell = 'px-2 py-1 rounded border border-hairline dark:border-hairline/30 bg-surface-bg dark:bg-surface-dark text-sm w-full';
const when = (d: string | null) => (d ? new Date(d).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' }) : '—');

function DeviceRow({ d, stations, onSave }: { d: Device; stations: Device[]; onSave: (id: string, body: Partial<Device>) => Promise<void> }) {
  const [form, setForm] = useState({ label: d.label ?? '', manufacturer: d.manufacturer ?? '', model: d.model ?? '', serialNumber: d.serialNumber ?? '' });
  const dirty = form.label !== (d.label ?? '') || form.manufacturer !== (d.manufacturer ?? '') || form.model !== (d.model ?? '') || form.serialNumber !== (d.serialNumber ?? '');
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm(f => ({ ...f, [k]: e.target.value }));
  return (
    <tr className={`border-t border-hairline dark:border-hairline/30 align-top ${d.status !== 'ACTIVE' ? 'opacity-60' : ''}`}>
      <td className="py-2 pr-2 text-xs"><span className="font-semibold text-sm">{KIND[d.kind]}</span><br />{d.id}<br />Visto: {when(d.lastSeenAt)}</td>
      <td className="pr-2"><input className={cell} placeholder="Nombre (p. ej. Tablet 3 · Quirófano)" maxLength={80} value={form.label} onChange={set('label')} /></td>
      <td className="pr-2"><input className={cell} placeholder="Fabricante" maxLength={60} value={form.manufacturer} onChange={set('manufacturer')} /><input className={`${cell} mt-1`} placeholder="Modelo" maxLength={60} value={form.model} onChange={set('model')} /></td>
      <td className="pr-2"><input className={cell} placeholder="Nº de serie" maxLength={60} value={form.serialNumber} onChange={set('serialNumber')} />
        {d.kind === 'PAD' && (
          <select className={`${cell} mt-1`} value={d.pairedWithId ?? ''} onChange={e => { void onSave(d.id, { pairedWithId: e.target.value || null }); }}>
            <option value="">Sin puesto</option>
            {stations.map(s => <option key={s.id} value={s.id}>{s.label || s.id}</option>)}
          </select>
        )}
      </td>
      <td className="whitespace-nowrap space-y-1">
        <div>{STATUS[d.status]}</div>
        {dirty && <button className="text-brand-600 hover:underline block" onClick={() => { void onSave(d.id, form); }}>Guardar</button>}
        {d.status === 'ACTIVE' && <button className="text-amber-700 hover:underline block" onClick={() => { if (window.confirm('¿Bloquear este dispositivo? Una tablet bloqueada deja de funcionar al momento.')) void onSave(d.id, { status: 'BLOCKED' }); }}>Bloquear</button>}
        {d.status !== 'ACTIVE' && <button className="text-emerald-700 hover:underline block" onClick={() => { void onSave(d.id, { status: 'ACTIVE' }); }}>Reactivar</button>}
        {d.status !== 'RETIRED' && <button className="text-red-700 hover:underline block" onClick={() => { if (window.confirm('¿Dar de baja este dispositivo?')) void onSave(d.id, { status: 'RETIRED' }); }}>Dar de baja</button>}
      </td>
    </tr>
  );
}

export function DeviceInventory() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [showRetired, setShowRetired] = useState(false);

  const load = useCallback(() => {
    api.get<Device[]>('/api/devices/inventory').then(r => setDevices(r.data)).catch(() => notify.error('No se pudo cargar el inventario'));
  }, []);
  useEffect(load, [load]);

  const save = async (id: string, body: Partial<Device>) => {
    try { await api.patch(`/api/devices/inventory/${id}`, body); load(); } catch (err) { notify.error(errorOf(err, 'No se pudo guardar')); }
  };
  const add = async (kind: 'PAD' | 'STATION') => {
    try { await api.post('/api/devices/inventory', { kind }); load(); } catch (err) { notify.error(errorOf(err, 'No se pudo registrar')); }
  };

  const stations = devices.filter(d => d.kind === 'STATION' && d.status === 'ACTIVE');
  const visible = devices.filter(d => showRetired || d.status !== 'RETIRED');

  return (
    <div className="bg-surface-card dark:bg-surface-dark-elevated rounded-xl border border-hairline dark:border-hairline/30 p-8 md:p-10 mb-6">
      <div className="flex items-center gap-4 mb-4">
        <div className="w-12 h-12 rounded-full bg-sky-100 dark:bg-sky-900/30 text-sky-600 flex items-center justify-center"><MonitorSmartphone size={24} /></div>
        <div>
          <h3 className="text-xl font-semibold text-ink dark:text-white">Inventario de dispositivos</h3>
          <p className="text-sm text-text-secondary">Las tablets aparecen al conectarse. Su nombre y nº de serie constan en la hoja de evidencias de cada firma. Bloquee una tablet perdida: deja de funcionar sin cambiar la contraseña del departamento.</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-3 mb-3 text-sm">
        <button className="px-3 py-1.5 rounded-md border border-hairline" onClick={() => { void add('PAD'); }}>+ Pad de firma</button>
        <button className="px-3 py-1.5 rounded-md border border-hairline" onClick={() => { void add('STATION'); }}>+ Puesto</button>
        <label className="inline-flex items-center gap-2 ml-auto"><input type="checkbox" checked={showRetired} onChange={e => setShowRetired(e.target.checked)} />Mostrar bajas</label>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-text-secondary"><th>Dispositivo</th><th>Nombre</th><th>Equipo</th><th>Nº de serie</th><th>Estado</th></tr></thead>
          <tbody>{visible.map(d => <DeviceRow key={`${d.id}-${d.status}-${d.label}-${d.serialNumber}`} d={d} stations={stations} onSave={save} />)}</tbody>
        </table>
      </div>
    </div>
  );
}
