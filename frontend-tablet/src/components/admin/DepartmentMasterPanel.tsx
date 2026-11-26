import { Building2, Plus, Trash2, Pencil, ShieldAlert, Check, X } from 'lucide-react';
import { useDepartments } from '../../features/departments/hooks/useDepartments';

export function DepartmentMasterPanel() {
  const {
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
  } = useDepartments();

  return (
    <div className="bg-surface-card dark:bg-surface-dark-elevated rounded-xl border border-hairline dark:border-hairline/30 p-8 md:p-10 transition-all duration-200">
      <div className="max-w-5xl mx-auto">
        <div className="flex items-center gap-4 mb-8">
          <div className="w-12 h-12 rounded-full bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center">
            <Building2 size={24} />
          </div>
          <div>
            <h3 className="text-xl font-semibold text-ink dark:text-white">Departamentos (Tenants)</h3>
            <p className="text-sm text-text-secondary">Panel Maestro de IT para gestión de departamentos</p>
          </div>
        </div>

        {/* Formulario Crear */}
        <div className="bg-surface-soft dark:bg-surface-dark-elevated rounded-lg p-6 mb-10 border border-surface-border">
          <h4 className="text-lg font-semibold text-text-primary mb-4 flex items-center gap-2">
            <Plus size={18} /> Dar de alta nuevo departamento
          </h4>
          
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
            <div>
              <label className="block text-sm font-semibold text-text-primary dark:text-white mb-2">Nombre</label>
              <input 
                type="text" 
                value={newName} 
                onChange={e => setNewName(e.target.value)} 
                placeholder="Ej. Traumatología"
                className="w-full px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md outline-none text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500 transition-all"
              />
            </div>
            <div>
              <label className="block text-sm font-semibold text-text-primary dark:text-white mb-2">Código (Slug)</label>
              <input 
                type="text" 
                value={newSlug} 
                onChange={e => setNewSlug(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))} 
                placeholder="ej. trauma"
                className="w-full px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md outline-none text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500 transition-all"
              />
            </div>
            <div>
              <label className="block text-sm font-semibold text-text-primary dark:text-white mb-2">Contraseña</label>
              <input 
                type="password" 
                value={newPassword} 
                onChange={e => setNewPassword(e.target.value)} 
                placeholder="••••••••"
                className="w-full px-4 py-3 bg-surface-bg dark:bg-surface-dark border border-hairline dark:border-hairline/20 rounded-md outline-none text-text-primary dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500 transition-all"
              />
            </div>
          </div>
          
          {errorMsg && <p className="text-status-error text-sm mb-4 font-medium">{errorMsg}</p>}
          
          <button 
            onClick={handleCreate}
            disabled={isCreating}
            className="bg-brand-500 hover:bg-brand-600 text-white px-6 py-3 rounded-full font-semibold transition-all flex items-center justify-center gap-2 disabled:opacity-50 mt-4"
          >
            {isCreating ? 'Creando...' : 'Crear Departamento'}
          </button>
        </div>

        {/* Tabla */}
        {loading ? (
          <div className="py-8 text-center text-text-secondary">Cargando departamentos...</div>
        ) : (
          <div className="overflow-x-auto border border-hairline dark:border-hairline/20 rounded-lg">
            <table className="w-full text-left text-sm">
              <thead className="bg-surface-soft dark:bg-surface-dark text-text-secondary border-b border-hairline dark:border-hairline/20">
                <tr>
                  <th className="px-4 py-3 font-semibold">Departamento</th>
                  <th className="px-4 py-3 font-semibold">Código</th>
                  <th className="px-4 py-3 font-semibold">Usuarios</th>
                  <th className="px-4 py-3 font-semibold">Documentos</th>
                  <th className="px-4 py-3 font-semibold text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {departments.map((dept) => (
                  <tr key={dept.id} className="border-b border-hairline dark:border-hairline/20 last:border-0 hover:bg-surface-soft/50 dark:hover:bg-surface-dark/50 transition-colors">
                    {editingDeptId === dept.id ? (
                      <>
                        <td className="px-4 py-4" colSpan={4}>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                            <div>
                              <label className="block text-xs font-medium text-text-secondary mb-1">Nombre</label>
                              <input type="text" value={editName} onChange={e => setEditName(e.target.value)}
                                className="w-full px-3 py-1.5 bg-surface-bg border border-surface-border rounded-md text-sm outline-none focus:border-brand-500" />
                            </div>
                            <div>
                              <label className="block text-xs font-medium text-text-secondary mb-1">Código</label>
                              <input type="text" value={editSlug} onChange={e => setEditSlug(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))}
                                disabled={isEditingDefault}
                                className={`w-full px-3 py-1.5 border border-surface-border rounded-md text-sm outline-none ${isEditingDefault ? 'bg-surface-soft text-text-muted cursor-not-allowed' : 'bg-surface-bg focus:border-brand-500'}`} />
                            </div>
                            <div>
                              <label className="block text-xs font-medium text-text-secondary mb-1">Nueva Contraseña (Opcional)</label>
                              <input type="password" value={editPassword} onChange={e => setEditPassword(e.target.value)} placeholder="••••••••"
                                className="w-full px-3 py-1.5 bg-surface-bg border border-surface-border rounded-md text-sm outline-none focus:border-brand-500" />
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-4 text-right space-x-2">
                          <button onClick={handleUpdate} className="p-1.5 bg-green-500 text-white rounded hover:bg-green-600 transition-colors" title="Guardar">
                            <Check size={16} />
                          </button>
                          <button onClick={() => setEditingDeptId(null)} className="p-1.5 bg-surface-strong text-text-primary rounded hover:bg-surface-border transition-colors" title="Cancelar">
                            <X size={16} />
                          </button>
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="px-4 py-4">
                          <div className="font-semibold text-text-primary">{dept.name}</div>
                          <div className="text-xs text-text-muted mt-1">ID: {dept.id.split('-')[0]}...</div>
                        </td>
                        <td className="px-4 py-4">
                          <span className="bg-surface-strong dark:bg-surface-dark text-text-secondary px-2 py-1 rounded-md font-mono text-xs">
                            {dept.slug}
                          </span>
                        </td>
                        <td className="px-4 py-4 text-text-secondary">
                          {dept._count?.users || 0}
                        </td>
                        <td className="px-4 py-4 text-text-secondary">
                          {dept._count?.documents || 0}
                        </td>
                        <td className="px-4 py-4 text-right flex justify-end gap-2 items-center">
                          <button 
                            onClick={() => startEdit(dept)}
                            className="p-2 text-text-neutral hover:text-brand-500 hover:bg-brand-500/10 rounded-md transition-colors"
                            title="Editar departamento"
                          >
                            <Pencil size={18} />
                          </button>
                          {dept.slug !== 'departamento-it' && (
                            <button 
                              onClick={() => handleDelete(dept.id, dept.slug)}
                              className="p-2 text-text-neutral hover:text-status-error hover:bg-status-error/10 rounded-md transition-colors"
                              title="Eliminar departamento"
                            >
                              <Trash2 size={18} />
                            </button>
                          )}
                          {dept.slug === 'departamento-it' && (
                            <span title="Departamento por defecto protegido">
                              <ShieldAlert size={18} className="text-status-warning inline-block" />
                            </span>
                          )}
                        </td>
                      </>
                    )}
                  </tr>
                ))}
                {departments.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-text-secondary">
                      No hay departamentos registrados.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
