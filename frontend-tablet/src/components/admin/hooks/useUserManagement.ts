import { useState, useEffect, useCallback } from 'react';
import api from '../../../lib/api';
import type { User } from '../UserManagement';
import { isValidPin, PIN_RULE_MESSAGE } from '../../../lib/pin';
import { apiErrorMessage } from '../../../lib/api-error';

export function useUserManagement(isAdmin: boolean) {
  const [users, setUsers] = useState<User[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [usersError, setUsersError] = useState('');
  
  const [departments, setDepartments] = useState<{id: string, name: string}[]>([]);
  const [userOpMsg, setUserOpMsg] = useState('');
  const [userOpErr, setUserOpErr] = useState('');

  const loadUsers = useCallback(() => {
    if (!isAdmin) return;
    setUsersLoading(true);
    api.get<User[]>('/api/global-users')
      .then((res) => { setUsers(res.data); setUsersError(''); })
      .catch(() => setUsersError('No se pudo cargar la lista de usuarios.'))
      .finally(() => setUsersLoading(false));
  }, [isAdmin]);

  const loadDepartments = useCallback(() => {
    if (!isAdmin) return;
    api.get<{id: string, name: string}[]>('/api/tenants')
      .then((res) => {
        setDepartments(res.data);
      })
      .catch(err => console.error('Error loading departments', err));
  }, [isAdmin]);

  useEffect(() => {
    loadUsers();
    loadDepartments();
    const handleRefresh = () => { loadUsers(); loadDepartments(); };
    window.addEventListener('admin-refresh', handleRefresh);
    return () => window.removeEventListener('admin-refresh', handleRefresh);
  }, [loadUsers, loadDepartments]);

  const triggerRefresh = () => window.dispatchEvent(new CustomEvent('admin-refresh'));

  const flash = (msg: string, isErr = false) => {
    if (isErr) { setUserOpErr(msg); setTimeout(() => setUserOpErr(''), 3500); }
    else { setUserOpMsg(msg); setTimeout(() => setUserOpMsg(''), 3500); }
  };

  const createUser = async (payload: { operatorId: string, name: string, role: string, pin: string, tenantId: string }, onSuccess: () => void) => {
    if (!payload.operatorId || !payload.name || !payload.role || !payload.pin || !payload.tenantId) {
      flash('Todos los campos son obligatorios.', true);
      return;
    }
    if (!isValidPin(payload.pin)) {
      flash(PIN_RULE_MESSAGE, true);
      return;
    }
    try {
      await api.post('/api/global-users', payload);
      flash('Usuario creado correctamente.');
      triggerRefresh();
      onSuccess();
    } catch (e: unknown) {
      flash(apiErrorMessage(e, 'Error al crear el usuario.'), true);
    }
  };

  const updateUser = async (id: string, payload: { tenantId: string, name: string, role: string, pin: string }, onSuccess: () => void) => {
    if (payload.pin && !isValidPin(payload.pin)) {
      flash(PIN_RULE_MESSAGE, true);
      return;
    }
    try {
      await api.put(`/api/global-users/${id}`, payload);
      flash('Usuario actualizado correctamente.');
      triggerRefresh();
      onSuccess();
    } catch (e: unknown) {
      flash(apiErrorMessage(e, 'Error al actualizar el usuario.'), true);
    }
  };

  const deleteUser = async (user: User) => {
    if (!window.confirm(`¿Eliminar al usuario "${user.name}" (${user.operatorId})?`)) return;
    try {
      await api.delete(`/api/global-users/${user.id}`);
      flash('Usuario eliminado correctamente.');
      triggerRefresh();
    } catch (e: unknown) {
      flash(apiErrorMessage(e, 'Error al eliminar el usuario.'), true);
    }
  };

  return {
    users,
    usersLoading,
    usersError,
    departments,
    userOpMsg,
    userOpErr,
    createUser,
    updateUser,
    deleteUser
  };
}
