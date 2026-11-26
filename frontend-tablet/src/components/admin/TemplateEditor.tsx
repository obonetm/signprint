import { Settings, PenTool, Type, CheckSquare, Save, Upload, X, Loader2 } from 'lucide-react';
import { TemplatePdfCanvas } from '../editor/TemplatePdfCanvas';
import { useTemplateEditor, UseTemplateEditorProps } from '../../features/templates/hooks/useTemplateEditor';
import type { EvidenceLevel } from '../../features/signatures/biometrics/evidence';
import { DOC_SIGNER_ROLES, SIGNER_ROLE_LABEL, type DocSignerRole } from '../../features/signatures/signers';
import { FIELD_TYPE_LABEL, FIELD_TYPES, isSignatureType } from '../../features/signatures/fields';
import { FieldProperties } from './FieldProperties';

export function TemplateEditor(props: UseTemplateEditorProps) {
  const {
    templateName,
    setTemplateName,
    keywords,
    setKeywords,
    filenamePattern,
    setFilenamePattern,
    requireFullRead,
    setRequireFullRead,
    expirationHours,
    setExpirationHours,
    elements,
    pdfSource,
    pdfFileName,
    currentPage,
    setCurrentPage,
    isSaving,
    successMsg,
    errorMsg,
    handleFileChange,
    addElement,
    updateElement,
    removeElement,
    handleSave
  } = useTemplateEditor(props);

  return (
    <div className="flex h-full bg-surface-soft dark:bg-surface-dark overflow-hidden font-sans w-full">
      {/* ── Sidebar Izquierdo (Herramientas y Configuración) ── */}
      <aside className="w-80 bg-white dark:bg-surface-dark-elevated border-r border-hairline dark:border-hairline/30 flex flex-col z-10 shrink-0">
        <div className="p-5 border-b border-gray-100 dark:border-hairline/30/70 bg-brand-500/10/50 dark:bg-surface-dark-elevated/50 relative">
          <button
            onClick={props.onClose}
            className="absolute top-5 right-5 text-text-neutral hover:text-text-primary dark:hover:text-gray-200"
            title="Volver a la lista"
          >
            <X size={20} />
          </button>
          <h2 className="text-xl font-bold text-ink dark:text-white flex items-center gap-2 pr-8">
            <Settings size={22} className="text-brand-500"/>
            {props.viewMode === 'create' ? 'Nueva Plantilla' : 'Editar Plantilla'}
          </h2>
          <p className="text-xs text-text-secondary dark:text-text-neutral mt-1">Configura las zonas interactivas</p>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-6">

          {/* Subida de PDF Muestra */}
          <div className="space-y-2">
            <label className="text-sm font-semibold text-text-primary dark:text-text-muted">PDF de Muestra (Base)</label>
            <label className="flex items-center justify-center w-full px-4 py-3 border-2 border-dashed border-blue-300 dark:border-blue-700/50 rounded-xl cursor-pointer hover:bg-brand-500/10 dark:hover:bg-surface-dark-elevated/50 transition-colors bg-white dark:bg-surface-dark">
              <div className="flex items-center gap-2 text-brand-600 dark:text-blue-400 font-medium text-sm overflow-hidden whitespace-nowrap text-ellipsis max-w-full">
                <Upload size={18} className="flex-shrink-0"/>
                <span className="truncate">{pdfFileName || 'Subir archivo PDF'}</span>
              </div>
              <input type="file" accept="application/pdf" className="hidden" onChange={handleFileChange} />
            </label>
            {props.viewMode === 'edit' && !pdfSource && (
              <p className="text-xs text-amber-600 bg-amber-50 p-2 rounded">Esta plantilla no tiene un PDF guardado. Puedes subir uno temporalmente para visualizarla y editarla.</p>
            )}
          </div>

          {/* Formulario de Metadatos */}
          <div className="space-y-4 pt-4 border-t border-gray-100 dark:border-hairline/30/70">
            <div>
              <label className="text-sm font-semibold text-text-primary dark:text-text-muted block mb-1.5">
                Nombre de la Plantilla
              </label>
              <input
                type="text"
                placeholder="Ej. Consentimiento Anestesia"
                className="w-full p-2.5 bg-surface-soft dark:bg-surface-dark border border-hairline dark:border-hairline/30 rounded-lg text-sm text-ink dark:text-white focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                value={templateName}
                onChange={e => setTemplateName(e.target.value)}
              />
            </div>
            <div>
              <label className="text-sm font-semibold text-text-primary dark:text-text-muted block mb-1.5">
                Keywords (Rule Engine)
              </label>
              <input
                type="text"
                placeholder="anestesia, cx_general"
                className="w-full p-2.5 bg-surface-soft dark:bg-surface-dark border border-hairline dark:border-hairline/30 rounded-lg text-sm text-ink dark:text-white focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                value={keywords}
                onChange={e => setKeywords(e.target.value)}
              />
              <p className="text-[10px] text-text-neutral mt-1">Separadas por comas. Asignación automática a nuevos PDFs.</p>
            </div>
            <div>
              <label className="text-sm font-semibold text-text-primary dark:text-text-muted block mb-1.5">
                Patrón de Nomenclatura (Opcional)
              </label>
              <input
                type="text"
                placeholder="ej. [NHC] - [NOMBRE] [APELLIDO1] - [APELLIDO2]"
                className="w-full p-2.5 bg-surface-soft dark:bg-surface-dark border border-hairline dark:border-hairline/30 rounded-lg text-sm text-ink dark:text-white focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                value={filenamePattern}
                onChange={e => setFilenamePattern(e.target.value)}
              />
              <p className="text-[10px] text-text-neutral mt-1">
                Variables: <code>[DNI]</code>, <code>[APELLIDO1]</code>, <code>[APELLIDO2]</code>, <code>[NOMBRE]</code>, <code>[NHC]</code>. Se añadirá fecha al final.
              </p>
            </div>
            {/* B6: caducidad por plantilla */}
            <div>
              <label htmlFor="template-expiration-hours" className="text-sm font-semibold text-text-primary dark:text-text-muted block mb-1.5">
                Caducidad (horas sin firmar)
              </label>
              <input
                id="template-expiration-hours"
                type="number"
                min={1}
                max={720}
                step={1}
                inputMode="numeric"
                placeholder="12 (por defecto)"
                className="w-full p-2.5 bg-surface-soft dark:bg-surface-dark border border-hairline dark:border-hairline/30 rounded-lg text-sm text-ink dark:text-white focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                value={expirationHours}
                onChange={e => setExpirationHours(e.target.value.replace(/[^\d]/g, ''))}
              />
              <p className="text-[10px] text-text-neutral mt-1">
                Pasado este tiempo sin firmar, el documento caduca y se borra su PDF. La bandeja avisa antes. Entre 1 y 720 h (30 días); vacío = 12 h.
              </p>
            </div>
            {/* B3: lectura obligatoria */}
            <label className="flex items-start gap-2 text-sm text-text-primary dark:text-text-muted">
              <input id="template-require-full-read" type="checkbox" className="mt-1" checked={requireFullRead} onChange={e => setRequireFullRead(e.target.checked)} />
              <span>
                <span className="font-semibold">Lectura obligatoria</span>
                <span className="block text-[10px] text-text-neutral">Cada firmante (salvo el profesional) debe pasar por todas las páginas antes de poder firmar. Queda en la hoja de evidencias.</span>
              </span>
            </label>
          </div>

          {/* Herramientas */}
          <div className={`space-y-3 pt-4 border-t border-gray-100 dark:border-hairline/30/70 ${!pdfSource && props.viewMode === 'create' ? 'opacity-50 pointer-events-none' : ''}`}>
            <label className="text-sm font-semibold text-text-primary dark:text-text-muted block mb-2">
              Añadir Elementos
            </label>
            <div className="grid grid-cols-2 gap-2">
              {FIELD_TYPES.map(type => {
                const Icon = isSignatureType(type) ? PenTool : type === 'checkbox' || type === 'radio' ? CheckSquare : Type;
                return (
                  <button key={type} onClick={() => addElement(type)} className="flex items-center gap-2 p-2 bg-white dark:bg-surface-dark-elevated border border-hairline dark:border-hairline/30 rounded-xl hover:border-blue-400 transition-all text-xs font-medium text-text-primary dark:text-white text-left">
                    <div className="p-1 bg-brand-500/10 text-brand-500 rounded-lg shrink-0"><Icon size={14} /></div>
                    {FIELD_TYPE_LABEL[type]}
                  </button>
                );
              })}
            </div>
          </div>

          {/* B2: propiedades de los campos que no son de firma */}
          {elements.some(el => !isSignatureType(el.type)) && (
            <div className="space-y-3 pt-4 border-t border-gray-100 dark:border-hairline/30/70">
              <label className="text-sm font-semibold text-text-primary dark:text-text-muted block">Campos</label>
              {elements.filter(el => !isSignatureType(el.type)).map(el => (
                <FieldProperties key={el.id} element={el} onChange={partial => updateElement(el.id, partial)} />
              ))}
            </div>
          )}

          {/* A3: nivel mínimo de evidencia por firma */}
          {elements.some(el => isSignatureType(el.type)) && (
            <div className="space-y-3 pt-4 border-t border-gray-100 dark:border-hairline/30/70">
              <label className="text-sm font-semibold text-text-primary dark:text-text-muted block">
                Firmantes y nivel de evidencia
              </label>
              <p className="text-[10px] text-text-neutral">
                Cada firma pertenece a un firmante; las firmas del mismo rol son del mismo firmante, en el orden en que aparecen.
                Al firmar, el profesional identifica a cada firmante (salvo a sí mismo).
              </p>
              <p className="text-[10px] text-text-neutral">
                N1: dedo o lápiz sin presión · N2: lápiz activo con presión · N3: dispositivo de biometría dedicado (todavía no disponible: solo se podrá firmar con justificación).
              </p>
              {elements.filter(el => isSignatureType(el.type)).map((el, i) => (
                <div key={el.id} className="p-3 rounded-xl border border-hairline dark:border-hairline/30 bg-white dark:bg-surface-dark space-y-2">
                  <p className="text-xs font-semibold text-text-primary dark:text-white">{el.type === 'iniciales' ? 'Iniciales' : 'Firma'} {i + 1} · página {el.page}</p>
                  <select
                    aria-label={`Firmante de la firma ${i + 1}`}
                    value={el.signerRole ?? 'PATIENT'}
                    onChange={e => updateElement(el.id, { signerRole: e.target.value as DocSignerRole })}
                    className="w-full p-2 bg-surface-soft dark:bg-surface-dark border border-hairline dark:border-hairline/30 rounded-lg text-sm text-ink dark:text-white"
                  >
                    {DOC_SIGNER_ROLES.map(role => <option key={role} value={role}>{SIGNER_ROLE_LABEL[role]}</option>)}
                  </select>
                  <label className="flex items-center gap-2 text-xs text-text-secondary dark:text-text-neutral">
                    <input
                      type="checkbox"
                      checked={el.signerOptional === true}
                      onChange={e => updateElement(el.id, { signerOptional: e.target.checked || undefined })}
                    />
                    Firma opcional (p. ej. testigo si lo hay)
                  </label>
                  <select
                    aria-label={`Nivel mínimo de la firma ${i + 1}`}
                    value={el.minEvidenceLevel ?? ''}
                    onChange={e => updateElement(el.id, {
                      minEvidenceLevel: e.target.value ? (e.target.value as EvidenceLevel) : undefined,
                      ...(e.target.value ? {} : { allowEvidenceOverride: undefined }),
                    })}
                    className="w-full p-2 bg-surface-soft dark:bg-surface-dark border border-hairline dark:border-hairline/30 rounded-lg text-sm text-ink dark:text-white"
                  >
                    <option value="">Sin mínimo</option>
                    <option value="N1">N1 · cualquier trazo</option>
                    <option value="N2">N2 · lápiz con presión</option>
                    <option value="N3">N3 · dispositivo dedicado</option>
                  </select>
                  {el.minEvidenceLevel && (
                    <label className="flex items-center gap-2 text-xs text-text-secondary dark:text-text-neutral">
                      <input
                        type="checkbox"
                        checked={el.allowEvidenceOverride === true}
                        onChange={e => updateElement(el.id, { allowEvidenceOverride: e.target.checked || undefined })}
                      />
                      Permitir firmar por debajo con justificación (queda auditado)
                    </label>
                  )}
                </div>
              ))}
            </div>
          )}

        </div>

        {/* Action Bottom */}
        <div className="p-5 border-t border-hairline dark:border-hairline/30 bg-white dark:bg-surface-dark-elevated">
          {errorMsg && <p className="text-xs text-red-500 mb-3 font-semibold">{errorMsg}</p>}
          {successMsg && <p className="text-xs text-emerald-500 mb-3 font-semibold">{successMsg}</p>}
          <button
            onClick={handleSave}
            disabled={isSaving || (!pdfSource && props.viewMode === 'create')}
            className="w-full py-3 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl flex items-center justify-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSaving ? <Loader2 size={18} className="animate-spin"/> : <Save size={18} />}
            {props.viewMode === 'create' ? 'Crear Plantilla' : 'Guardar Cambios'}
          </button>
        </div>
      </aside>

      {/* ── Lienzo Central (Canvas PDF) ── */}
      <TemplatePdfCanvas
        pdfSource={pdfSource}
        elements={elements}
        onUpdateElement={updateElement}
        onRemoveElement={removeElement}
        currentPage={currentPage}
        setCurrentPage={setCurrentPage}
      />
    </div>
  );
}
