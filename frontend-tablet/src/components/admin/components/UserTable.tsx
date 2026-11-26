import { useState } from 'react';
import { Pencil, Trash2, Check, X } from 'lucide-react';
import type { User } from '../UserManagement';
import { PIN_MAX_LENGTH } from '../../../lib/pin';

const ROLE_LABELS: Record<string, string> = {
  IT: 'IT',
  doctor: 'Médico',
  nurse: 'Enfermería',
  administrative: 'Administrativo/a'
};

const ROLE_COLORS: Record<string, string> = {
  IT: 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300',
  doctor: 'bg-blue-100 text-blue-700 dark:bg-brand-500/10 dark:text-blue-300',
  nurse: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300',
  administrative: 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300'
};

interface UserTableProps {
  users: User[];
  departments: { id: string, name: string }[];
  onUpdate: (id: string, payload: { tenantId: string, name: string, role: string, pin: string }, onSuccess: () => void) => void;
  onDelete: (user: User) => void;
}

export function UserTable({ users, departments, onUpdate, onDelete }: UserTableProps) {
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState('');
  const [editPin, setEditPin] = useState('');
  const [editTenantId, setEditTenantId] = useState('');

  const startEdit = (user: User) => {
    setEditingUser(user);
    setEditName(user.name);
    setEditRole(user.role);
    setEditPin(user.pin);
    setEditTenantId(user.tenantId);
  };

  const handleUpdate = () => {
    if (!editingUser) return;
    onUpdate(editingUser.id, {
      tenantId: editTenantId,
      name: editName,
      role: editRole,
      pin: editPin
    }, () => {
      setEditingUser(null);
    });
  };

  return (
    <div className="overflow-x-auto border border-hairline dark:border-hairline/20 rounded-lg">
      <table className="w-full text-left text-sm">
        <thead className="bg-surface-soft dark:bg-surface-dark text-text-secondary border-b border-hairline dark:border-hairline/20">
          <tr>
            <th className="px-4 py-3 font-semibold">ID Profesional</th>
            <th className="px-4 py-3 font-semibold">Departamento</th>
            <th className="px-4 py-3 font-semibold">Nombre</th>
            <th className="px-4 py-3 font-semibold">Rol</th>
            <th className="px-4 py-3 font-semibold">PIN</th>
            <th className="px-4 py-3 font-semibold text-right">Acciones</th>
          </tr>
        </thead>
        <tbody>
          {users.map((user) => (
            <tr key={user.id} className="border-b border-hairline dark:border-hairline/20 last:border-0 hover:bg-surface-soft/50 dark:hover:bg-surface-dark/50 transition-colors">
              {editingUser?.id === user.id ? (
                <>
                  <td className="py-3 px-4 font-mono text-xs text-text-secondary">{user.operatorId}</td>
                  <td className="py-2 px-4">
                    <select value={editTenantId} onChange={(e) => setEditTenantId(e.target.value)}
                      className="w-full px-2 py-1 border border-surface-border rounded-md text-sm bg-surface-card text-text-primary focus:ring-1 focus:ring-brand-500 outline-none">
                      {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                    </select>
                  </td>
                  <td className="px-4 py-4">
                    <input type="text" value={editName} onChange={(e) => setEditName(e.target.value)}
                      className="w-full px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md outline-none text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500 transition-all text-sm"/>
                  </td>
                  <td className="px-4 py-4">
                    <select value={editRole} onChange={(e) => setEditRole(e.target.value)}
                      className="w-full px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md outline-none text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500 transition-all text-sm">
                      <option value="IT">IT</option>
                      <option value="doctor">Médico</option>
                      <option value="nurse">Enfermería</option>
                      <option value="administrative">Administrativo/a</option>
                    </select>
                  </td>
                  <td className="px-4 py-4">
                    <input type="password" value={editPin} onChange={(e) => setEditPin(e.target.value.replace(/\D/g, ''))} maxLength={PIN_MAX_LENGTH} inputMode="numeric"
                      className="w-20 px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md outline-none text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500 transition-all text-center text-sm"/>
                  </td>
                  <td className="px-4 py-4 text-right space-x-1">
                    <button onClick={handleUpdate}
                      className="inline-flex items-center gap-1 text-green-600 hover:text-green-800 font-medium py-1.5 px-3 rounded-full hover:bg-green-50 dark:hover:bg-green-900/20 transition-all hover:-translate-y-[1px]">
                      <Check size={14} /> Guardar
                    </button>
                    <button onClick={() => setEditingUser(null)}
                      className="inline-flex items-center gap-1 text-text-secondary hover:text-text-primary font-medium py-1.5 px-3 rounded-full hover:bg-surface-bg dark:hover:bg-surface-dark transition-colors">
                      <X size={14} /> Cancelar
                    </button>
                  </td>
                </>
              ) : (
                <>
                  <td className="py-3 px-4 font-mono text-xs text-text-secondary">{user.operatorId}</td>
                  <td className="py-3 px-4 text-xs font-medium text-text-secondary">{user.tenant?.name || 'N/A'}</td>
                  <td className="py-3 px-4 font-medium text-text-primary">{user.name}</td>
                  <td className="py-3 px-4">
                    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${ROLE_COLORS[user.role] || ''}`}>
                      {ROLE_LABELS[user.role] || user.role}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-text-secondary font-mono text-sm">****</td>
                  <td className="px-4 py-4 text-right space-x-1">
                    <button onClick={() => startEdit(user)}
                      className="inline-flex items-center gap-1 text-brand-600 hover:text-blue-800 font-medium py-1.5 px-3 rounded-full hover:bg-brand-500/10 dark:hover:bg-blue-900/20 transition-all hover:-translate-y-[1px] text-xs">
                      <Pencil size={12} /> Editar
                    </button>
                    <button onClick={() => onDelete(user)}
                      className="inline-flex items-center gap-1 text-red-600 hover:text-red-800 font-medium py-1.5 px-3 rounded-full hover:bg-red-50 dark:hover:bg-red-900/20 transition-all hover:-translate-y-[1px] text-xs">
                      <Trash2 size={12} /> Eliminar
                    </button>
                  </td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
