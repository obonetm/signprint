import { useState, useEffect, useCallback } from 'react';
import api from '../../../lib/api';
import { notify } from '../../../lib/notify';
import { apiErrorMessage } from '../../../lib/api-error';

export interface Department {
  id: string;
  name: string;
  slug: string;
  isActive: boolean;
  createdAt: string;
  _count?: {
    users: number;
    documents: number;
  };
}

export function useDepartments() {
  const [departments, setDepartments] = useState<Department[]>([]);
  const [loading, setLoading] = useState(true);
  
  // Nuevo Departamento
  const [newName, setNewName] = useState('');
  const [newSlug, setNewSlug] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Edición
  const [editingDeptId, setEditingDeptId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editSlug, setEditSlug] = useState('');
  const [editPassword, setEditPassword] = useState('');
  const [isEditingDefault, setIsEditingDefault] = useState(false);

  const fetchDepartments = useCallback(() => {
    setLoading(true);
    api.get<Department[]>('/api/tenants')
      .then((res) => setDepartments(res.data))
      .catch((err: unknown) => {
        console.error('Error fetching departments:', err);
        setErrorMsg('Error al cargar departamentos (asegúrate de tener permisos de IT).');
      })
      .finally(() => setLoading(false));
  }, []);

  const triggerRefresh = useCallback(() => {
    window.dispatchEvent(new CustomEvent('admin-refresh'));
  }, []);

  useEffect(() => {
    fetchDepartments();
    const handleRefresh = () => fetchDepartments();
    window.addEventListener('admin-refresh', handleRefresh);
    return () => window.removeEventListener('admin-refresh', handleRefresh);
  }, [fetchDepartments]);

  const handleCreate = useCallback(async () => {
    if (!newName || !newSlug || !newPassword) {
      setErrorMsg('Rellena todos los campos (Nombre, Código y Contraseña)');
      return;
    }
    
    setIsCreating(true);
    setErrorMsg('');
    
    try {
      await api.post('/api/tenants', {
        name: newName,
        slug: newSlug,
        password: newPassword
      });
      
      setNewName('');
      setNewSlug('');
      setNewPassword('');
      triggerRefresh();
    } catch (err: unknown) {
      setErrorMsg(apiErrorMessage(err, 'Error al crear departamento'));
    } finally {
      setIsCreating(false);
    }
  }, [newName, newSlug, newPassword, triggerRefresh]);

  const handleDelete = useCallback(async (id: string, slug: string) => {
    if (slug === 'departamento-it') {
      notify.error('No se puede eliminar el departamento por defecto.');
      return;
    }
    
    if (window.confirm(`⚠️ PELIGRO ⚠️\n¿Estás seguro de eliminar el departamento ${slug}? Se borrarán TODOS sus usuarios, documentos y plantillas de forma irreversible.`)) {
      try {
        await api.delete(`/api/tenants/${id}`);
        triggerRefresh();
      } catch (err: unknown) {
        notify.error(apiErrorMessage(err, 'Error al eliminar departamento'));
      }
    }
  }, [triggerRefresh]);

  const startEdit = useCallback((dept: Department) => {
    setEditingDeptId(dept.id);
    setEditName(dept.name);
    setEditSlug(dept.slug);
    setEditPassword('');
    setIsEditingDefault(dept.slug === 'departamento-it');
  }, []);

  const handleUpdate = useCallback(async () => {
    if (!editingDeptId) return;
    try {
      const payload: { name: string; slug?: string; password?: string } = { name: editName };
      if (!isEditingDefault) payload.slug = editSlug;
      if (editPassword) payload.password = editPassword;
      await api.put(`/api/tenants/${editingDeptId}`, payload);
      setEditingDeptId(null);
      triggerRefresh();
    } catch (err: unknown) {
      notify.error(apiErrorMessage(err, 'Error al actualizar departamento'));
    }
  }, [editingDeptId, editName, editSlug, editPassword, isEditingDefault, triggerRefresh]);

  return {
    departments,
    loading,
    newName,
    setNewName,
    newSlug,
    setNewSlug,
    newPassword,
    setNewPassword,
    isCreating,
    errorMsg,
    editingDeptId,
    setEditingDeptId,
    editName,
    setEditName,
    editSlug,
    setEditSlug,
    editPassword,
    setEditPassword,
    isEditingDefault,
    handleCreate,
    handleDelete,
    startEdit,
    handleUpdate,
  };
}
