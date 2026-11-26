import { ShieldAlert } from 'lucide-react';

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

interface UserAccessDeniedProps {
  loggedOperatorId: string;
  currentUserRole: string | null;
  onLogout: () => void;
}

export function UserAccessDenied({ loggedOperatorId, currentUserRole, onLogout }: UserAccessDeniedProps) {
  return (
    <div className="bg-surface-card rounded-xl border border-surface-border p-6 flex items-center justify-between">
      <div className="flex items-center gap-4">
        <ShieldAlert className="text-text-neutral shrink-0" size={24} />
        <div>
          <p className="text-sm font-medium text-text-primary">
            Sesión iniciada como <span className="font-semibold">{loggedOperatorId}</span>
            <span className={`ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${ROLE_COLORS[currentUserRole || ''] || 'bg-surface-bg text-text-secondary'}`}>
              {ROLE_LABELS[currentUserRole || ''] || currentUserRole}
            </span>
          </p>
          <p className="text-xs text-text-neutral mt-0.5">La gestión de usuarios requiere el rol <strong>IT</strong>.</p>
        </div>
      </div>
      <button onClick={onLogout} className="text-xs text-text-neutral hover:text-red-500 transition-colors font-medium ml-4">
        Cerrar sesión
      </button>
    </div>
  );
}
