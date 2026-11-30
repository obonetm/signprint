import React, { useState, useEffect } from 'react';
import api, { API_BASE } from '../../lib/api';
import { apiErrorMessage } from '../../lib/api-error';
import { Building2, Plus, Trash2, ArrowRight, Loader2, X, Pencil } from 'lucide-react';
import { useTenant } from '../../contexts/TenantContext';
import { notify } from '../../lib/notify';
import type { SuperAdminTenant } from '../../types';

/** Igual que TENANT_PASSWORD_MIN_LENGTH del servidor (backend/src/constants.ts) */
const TENANT_PASSWORD_MIN_LENGTH = 10;
const BASE = '/api/superadmin/tenants';
const input = 'w-full h-11 px-3 rounded-xl border border-brand-200 bg-surface-base text-text-primary focus:outline-none focus:ring-2 focus:ring-purple-500';
const label = 'block text-sm font-medium text-text-secondary mb-1';

export const SuperAdminTenantsView: React.FC = () => {
  const [tenants, setTenants] = useState<SuperAdminTenant[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const { setTenant } = useTenant();
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ name: '', slug: '', password: '' });
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [editing, setEditing] = useState<SuperAdminTenant | null>(null);
  const [editForm, setEditForm] = useState({ name: '', slug: '', password: '', isActive: true });
  const [saving, setSaving] = useState(false);

  const fetchTenants = async () => {
    setIsLoading(true);
    try {
      // DUP-10: el cliente común pone el token y trata el 401 (antes axios directo, con el token a mano)
      const res = await api.get<SuperAdminTenant[]>(`${API_BASE}${BASE}`);
      setTenants(res.data);
    } catch (err) {
      console.error(err);
      notify.error(apiErrorMessage(err, 'Error al cargar departamentos'));
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchTenants();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = form.name.trim();
    const slug = form.slug.trim();
    if (!name || !slug || !form.password) { notify.error('Rellene el nombre, el código y la contraseña.'); return; }
    if (form.password.length < TENANT_PASSWORD_MIN_LENGTH) {
      notify.error(`La contraseña debe tener al menos ${TENANT_PASSWORD_MIN_LENGTH} caracteres.`);
      return;
    }
    setCreating(true);
    try {
      await api.post(`${API_BASE}${BASE}`, { name, slug, password: form.password });
      notify.success(`Departamento ${name} creado. Su contraseña deberá cambiarse en el primer acceso.`);
      setForm({ name: '', slug: '', password: '' });
      setShowCreate(false);
      await fetchTenants();
    } catch (err) {
      notify.error(apiErrorMessage(err, 'Error al crear el departamento'));
    } finally {
      setCreating(false);
    }
  };

  const startEdit = (t: SuperAdminTenant) => {
    setShowCreate(false);
    setEditing(t);
    setEditForm({ name: t.name, slug: t.slug, password: '', isActive: t.isActive });
  };

  // Solo se envía lo que cambia; la contraseña en blanco se conserva (si se escribe, se pedirá cambiarla al entrar)
  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const name = editForm.name.trim();
    const slug = editForm.slug.trim();
    if (!name || !slug) { notify.error('El nombre y el código son obligatorios.'); return; }
    if (editForm.password && editForm.password.length < TENANT_PASSWORD_MIN_LENGTH) {
      notify.error(`La contraseña debe tener al menos ${TENANT_PASSWORD_MIN_LENGTH} caracteres.`);
      return;
    }
    const body: Record<string, string | boolean> = {};
    if (name !== editing.name) body.name = name;
    if (slug !== editing.slug) body.slug = slug;
    if (editForm.password) body.password = editForm.password;
    if (editForm.isActive !== editing.isActive) body.isActive = editForm.isActive;
    if (Object.keys(body).length === 0) { notify.info('No hay cambios que guardar.'); return; }
    if (body.isActive === false && !window.confirm(`¿Desactivar «${editing.name}»? Sus tablets y profesionales no podrán entrar hasta que se vuelva a activar.`)) return;
    setSaving(true);
    try {
      await api.put(`${API_BASE}${BASE}/${encodeURIComponent(editing.id)}`, body);
      notify.success(`Departamento ${name} actualizado.`);
      setEditing(null);
      await fetchTenants();
    } catch (err) {
      notify.error(apiErrorMessage(err, 'Error al actualizar el departamento'));
    } finally {
      setSaving(false);
    }
  };

  // La baja borra usuarios, documentos y auditoría del departamento (sus archivos se apartan en el servidor):
  // se confirma escribiendo su código, como en otras acciones irreversibles
  const handleDelete = async (t: SuperAdminTenant) => {
    const typed = window.prompt(
      `Se eliminará el departamento «${t.name}» con sus usuarios, documentos y auditoría. Sus archivos se apartan en el servidor, pero la baja no se puede deshacer desde la aplicación.

Escriba su código (${t.slug}) para confirmar:`,
    );
    if (typed === null) return;
    if (typed.trim() !== t.slug) { notify.error('El código no coincide: no se ha eliminado nada.'); return; }
    setDeletingId(t.id);
    try {
      await api.delete(`${API_BASE}${BASE}/${encodeURIComponent(t.id)}`);
      notify.success(`Departamento ${t.name} eliminado.`);
      await fetchTenants();
    } catch (err) {
      notify.error(apiErrorMessage(err, 'Error al eliminar el departamento'));
    } finally {
      setDeletingId(null);
    }
  };

  const handleImpersonate = (tenantId: string, tenantName: string) => {
    // The superadmin token is already in localStorage.
    // We just set the tenant ID in context. 
    // App.tsx will automatically render AppLayout for this tenant.
    // The API interceptor (which we must ensure) will need to send X-Impersonate-Tenant-Id if role is SUPERADMIN
    setTenant(tenantId, tenantName);
  };

  return (
    <div className="p-8 max-w-6xl mx-auto h-full overflow-y-auto">
      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-3xl font-bold text-text-primary">Departamentos</h1>
          <p className="text-text-secondary mt-1">Gestión global de inquilinos del hospital</p>
        </div>
        <button
          className="flex items-center gap-2 bg-purple-600 hover:bg-purple-700 text-white px-4 py-2 rounded-xl transition-colors font-medium shadow-sm"
          onClick={() => { setEditing(null); setShowCreate(true); }}
        >
          <Plus size={20} />
          Nuevo Departamento
        </button>
      </div>

      {showCreate && (
        <form onSubmit={e => void handleCreate(e)} className="mb-8 bg-surface-base border border-brand-200 rounded-2xl p-6 shadow-sm" aria-label="Nuevo departamento">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-bold text-text-primary">Nuevo departamento</h2>
            <button type="button" onClick={() => setShowCreate(false)} className="h-11 w-11 flex items-center justify-center rounded-xl hover:bg-brand-50" title="Cerrar"><X size={18} /></button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label htmlFor="sa-tenant-name" className={label}>Nombre</label>
              <input id="sa-tenant-name" className={input} value={form.name} maxLength={120} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
            </div>
            <div>
              <label htmlFor="sa-tenant-slug" className={label}>Código</label>
              <input id="sa-tenant-slug" className={input} value={form.slug} maxLength={64} onChange={e => setForm(f => ({ ...f, slug: e.target.value }))} />
            </div>
            <div>
              <label htmlFor="sa-tenant-password" className={label}>Contraseña inicial</label>
              <input id="sa-tenant-password" type="password" autoComplete="new-password" className={input} value={form.password} onChange={e => setForm(f => ({ ...f, password: e.target.value }))} />
            </div>
          </div>
          <p className="text-xs text-text-secondary mt-2">Código: letras, números, punto, guion o guion bajo. Contraseña: al menos {TENANT_PASSWORD_MIN_LENGTH} caracteres; se pedirá cambiarla en el primer acceso.</p>
          <div className="mt-4 flex justify-end">
            <button type="submit" disabled={creating} className="h-11 px-6 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-semibold flex items-center gap-2 disabled:opacity-50">
              {creating && <Loader2 className="animate-spin" size={18} />} Crear departamento
            </button>
          </div>
        </form>
      )}

      {editing && (
        <form onSubmit={e => void handleUpdate(e)} className="mb-8 bg-surface-base border border-brand-200 rounded-2xl p-6 shadow-sm" aria-label="Editar departamento">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-bold text-text-primary">Editar «{editing.name}»</h2>
            <button type="button" onClick={() => setEditing(null)} className="h-11 w-11 flex items-center justify-center rounded-xl hover:bg-brand-50" title="Cerrar"><X size={18} /></button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label htmlFor="sa-edit-name" className={label}>Nombre</label>
              <input id="sa-edit-name" className={input} value={editForm.name} maxLength={120} onChange={e => setEditForm(f => ({ ...f, name: e.target.value }))} />
            </div>
            <div>
              <label htmlFor="sa-edit-slug" className={label}>Código</label>
              <input id="sa-edit-slug" className={input} value={editForm.slug} maxLength={64} onChange={e => setEditForm(f => ({ ...f, slug: e.target.value }))} />
            </div>
            <div>
              <label htmlFor="sa-edit-password" className={label}>Contraseña nueva (opcional)</label>
              <input id="sa-edit-password" type="password" autoComplete="new-password" className={input} value={editForm.password} onChange={e => setEditForm(f => ({ ...f, password: e.target.value }))} />
            </div>
          </div>
          <label className="mt-4 flex items-center gap-3 text-text-primary">
            <input type="checkbox" className="h-5 w-5" checked={editForm.isActive} onChange={e => setEditForm(f => ({ ...f, isActive: e.target.checked }))} />
            Activo
          </label>
          <p className="text-xs text-text-secondary mt-2">Deje la contraseña en blanco para conservarla. Si la cambia, el departamento deberá elegir otra en su primer acceso. El departamento por defecto no cambia de código ni se puede desactivar.</p>
          <div className="mt-4 flex justify-end">
            <button type="submit" disabled={saving} className="h-11 px-6 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-semibold flex items-center gap-2 disabled:opacity-50">
              {saving && <Loader2 className="animate-spin" size={18} />} Guardar cambios
            </button>
          </div>
        </form>
      )}

      {isLoading ? (
        <div className="flex justify-center py-12"><Loader2 className="animate-spin text-purple-600" size={32} /></div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {tenants.map(t => (
            <div key={t.id} className="bg-surface-base border border-brand-200 rounded-2xl p-6 shadow-sm flex flex-col">
              <div className="flex items-start justify-between mb-4">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 bg-brand-50 rounded-xl flex items-center justify-center text-brand-500">
                    <Building2 size={24} />
                  </div>
                  <div>
                    <h3 className="font-bold text-lg text-text-primary">{t.name}</h3>
                    <span className="text-xs text-text-secondary font-mono">{t.slug}</span>
                  </div>
                </div>
              </div>
              
              <div className="flex items-center justify-between text-sm text-text-secondary mb-6">
                <span>{t._count?.documents || 0} docs</span>
                <span>{t._count?.users || 0} usuarios</span>
                <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${t.isActive ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                  {t.isActive ? 'Activo' : 'Inactivo'}
                </span>
              </div>

              <div className="mt-auto flex items-center gap-2">
                <button
                  onClick={() => handleImpersonate(t.id, t.name)}
                  className="flex-1 flex items-center justify-center gap-2 bg-brand-50 hover:bg-brand-100 text-brand-600 py-2 rounded-xl font-medium transition-colors"
                >
                  Administrar <ArrowRight size={16} />
                </button>
                <button
                  type="button"
                  onClick={() => startEdit(t)}
                  title={`Editar ${t.name}`}
                  aria-label={`Editar ${t.name}`}
                  className="p-2 text-text-neutral hover:text-brand-600 transition-colors bg-surface-subtle hover:bg-brand-50 rounded-xl"
                >
                  <Pencil size={20} />
                </button>
                <button
                  type="button"
                  onClick={() => void handleDelete(t)}
                  disabled={deletingId === t.id}
                  title={`Eliminar ${t.name}`}
                  aria-label={`Eliminar ${t.name}`}
                  className="p-2 text-text-neutral hover:text-red-500 transition-colors bg-surface-subtle hover:bg-red-50 rounded-xl disabled:opacity-50"
                >
                  {deletingId === t.id ? <Loader2 className="animate-spin" size={20} /> : <Trash2 size={20} />}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
