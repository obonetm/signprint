import { useState } from 'react';
import { Users, UserPlus } from 'lucide-react';
import { useUserManagement } from './hooks/useUserManagement';
import { UserForm } from './components/UserForm';
import { UserTable } from './components/UserTable';
import { UserAccessDenied } from './components/UserAccessDenied';

export interface User {
  id: string;
  operatorId: string;
  name: string;
  role: string;
  pin: string;
  tenantId: string;
  tenant?: {
    name: string;
  };
}

interface UserManagementProps {
  isAdmin: boolean;
  loggedOperatorId: string;
  currentUserRole: string | null;
  onLogout: () => void;
}

export function UserManagement({ isAdmin, loggedOperatorId, currentUserRole, onLogout }: UserManagementProps) {
  const [showNewForm, setShowNewForm] = useState(false);
  const {
    users,
    usersLoading,
    usersError,
    departments,
    userOpMsg,
    userOpErr,
    createUser,
    updateUser,
    deleteUser
  } = useUserManagement(isAdmin);

  if (!isAdmin) {
    return (
      <UserAccessDenied
        loggedOperatorId={loggedOperatorId}
        currentUserRole={currentUserRole}
        onLogout={onLogout}
      />
    );
  }

  return (
    <div className="bg-surface-card dark:bg-surface-dark-elevated rounded-xl border border-hairline dark:border-hairline/30 p-8 md:p-10 transition-all duration-200">
      <div className="flex items-center justify-between gap-4 mb-8">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-full bg-purple-100 dark:bg-purple-900/30 text-purple-600 dark:text-purple-400 flex items-center justify-center">
            <Users size={24} />
          </div>
          <div>
            <h3 className="text-xl font-semibold text-ink dark:text-white">Gestión Global de Usuarios</h3>
            <p className="text-sm text-text-secondary">
              Sesión: <span className="font-semibold text-purple-600">{loggedOperatorId}</span>
              <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300">IT</span>
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={onLogout}
            className="text-xs text-text-neutral hover:text-red-500 transition-colors font-medium px-4 py-2 border border-surface-border rounded-full hover:border-red-300">
            Cerrar sesión
          </button>
          <button
            onClick={() => setShowNewForm(f => !f)}
            className="bg-brand-500 hover:bg-brand-600 text-white px-6 py-3 rounded-full font-semibold transition-all flex items-center justify-center gap-2 disabled:opacity-50"
          >
            <UserPlus size={20} /> Nuevo usuario
          </button>
        </div>
      </div>

      {userOpErr && <p className="text-red-600 dark:text-red-400 text-sm mb-4 font-medium">{userOpErr}</p>}
      {userOpMsg && <p className="text-green-600 dark:text-green-400 text-sm mb-4 font-medium">{userOpMsg}</p>}
      {usersError && <p className="text-red-500 text-sm mb-4">{usersError}</p>}

      {showNewForm && (
        <UserForm
          departments={departments}
          onSubmit={createUser}
          onCancel={() => setShowNewForm(false)}
        />
      )}

      {usersLoading ? (
        <p className="text-sm text-text-secondary text-center py-6">Cargando usuarios...</p>
      ) : (
        <UserTable
          users={users}
          departments={departments}
          onUpdate={updateUser}
          onDelete={deleteUser}
        />
      )}
    </div>
  );
}
