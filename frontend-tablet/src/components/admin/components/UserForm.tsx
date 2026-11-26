import { useState, useEffect } from 'react';
import { Check, X } from 'lucide-react';
import { PIN_MIN_LENGTH, PIN_MAX_LENGTH } from '../../../lib/pin';
import { ROLES } from '../../../types';

interface UserFormProps {
  departments: { id: string, name: string }[];
  onSubmit: (payload: { operatorId: string, name: string, role: string, pin: string, tenantId: string }, onSuccess: () => void) => void;
  onCancel: () => void;
}

export function UserForm({ departments, onSubmit, onCancel }: UserFormProps) {
  const [newOperatorId, setNewOperatorId] = useState('');
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState<string>(ROLES.NURSE);
  const [newPin, setNewPin] = useState('1234');
  const [newTenantId, setNewTenantId] = useState('');

  useEffect(() => {
    if (departments.length > 0 && !newTenantId) {
      setNewTenantId(departments[0].id);
    }
  }, [departments, newTenantId]);

  const handleSubmit = () => {
    onSubmit({
      operatorId: newOperatorId,
      name: newName,
      role: newRole,
      pin: newPin,
      tenantId: newTenantId
    }, () => {
      setNewOperatorId('');
      setNewName('');
      setNewRole(ROLES.NURSE);
      setNewPin('1234');
      if (departments.length > 0) {
        setNewTenantId(departments[0].id);
      }
    });
  };

  return (
    <div className="mb-6 p-4 bg-surface-bg rounded-xl border border-surface-border space-y-3">
      <h3 className="text-sm font-semibold text-text-primary">Nuevo Profesional</h3>
      <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
        <select value={newTenantId} onChange={(e) => setNewTenantId(e.target.value)}
          className="w-full px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md outline-none text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500 transition-all">
          {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <input
          type="text" placeholder="ID Profesional (ej. NURSE-005)" value={newOperatorId}
          onChange={(e) => setNewOperatorId(e.target.value.toUpperCase())}
          className="w-full px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md outline-none text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500 transition-all"
        />
        <input
          type="text" placeholder="Nombre completo" value={newName}
          onChange={(e) => setNewName(e.target.value)}
          className="w-full px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md outline-none text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500 transition-all"
        />
        <select value={newRole} onChange={(e) => setNewRole(e.target.value)}
          className="w-full px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md outline-none text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500 transition-all">
          <option value="IT">IT</option>
          <option value="doctor">Médico</option>
          <option value="nurse">Enfermería</option>
          <option value="administrative">Administrativo/a</option>
        </select>
        <input
          type="password" placeholder={`PIN (${PIN_MIN_LENGTH}–${PIN_MAX_LENGTH} dígitos)`} value={newPin} maxLength={PIN_MAX_LENGTH} inputMode="numeric"
          onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))}
          className="w-full px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md outline-none text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500 transition-all text-center"
        />
      </div>
      <div className="flex gap-2">
        <button onClick={handleSubmit}
          className="bg-brand-500 hover:bg-brand-600 text-white px-6 py-3 rounded-full font-semibold transition-all flex items-center justify-center gap-2 disabled:opacity-50">
          <Check size={20} /> Crear
        </button>
        <button onClick={onCancel}
          className="px-6 py-3 rounded-full font-semibold transition-all flex items-center justify-center gap-2 bg-surface-strong text-text-primary hover:bg-surface-border">
          <X size={20} /> Cancelar
        </button>
      </div>
    </div>
  );
}
