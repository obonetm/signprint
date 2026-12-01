import { useMemo, useState } from 'react';
import { TemplateList } from '../../components/it/TemplateList';
import { TemplateEditor } from '../../components/it/TemplateEditor';
import type { TemplateElement } from '../../features/templates/components/TemplatePdfCanvas';
import type { Template } from '../../types';
import { API_BASE } from '../../lib/api';

type ViewMode = 'list' | 'create' | 'edit';


interface TemplateBuilderProps {
  onBack?: () => void;
}

export function TemplateBuilder({ onBack }: TemplateBuilderProps) {
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [templateToEdit, setTemplateToEdit] = useState<Template | null>(null);

  const handleCreateNew = () => {
    setTemplateToEdit(null);
    setViewMode('create');
  };

  const handleEdit = (template: Template) => {
    setTemplateToEdit(template);
    setViewMode('edit');
  };

  const handleCloseEditor = () => {
    setViewMode('list');
    setTemplateToEdit(null);
  };

  // Datos iniciales del editor, calculados solo al cambiar de plantilla o de modo. Si se recalcularan en cada
  // render (App se vuelve a renderizar con cada evento de socket), `initialElements` sería un array nuevo y el
  // editor resetearía el formulario, perdiendo las ediciones sin guardar.
  const initial = useMemo(() => initialEditorData(viewMode, templateToEdit), [viewMode, templateToEdit]);

  if (viewMode === 'list') {
    return (
      <TemplateList
        onBack={onBack}
        onCreateNew={handleCreateNew}
        onEdit={handleEdit}
      />
    );
  }

  return (
    <TemplateEditor
      viewMode={viewMode}
      templateId={templateToEdit?.id}
      {...initial}
      onClose={handleCloseEditor}
    />
  );
}

/** Valores iniciales del editor: vacíos al crear; los de la plantilla al editar. */
export function initialEditorData(viewMode: ViewMode, template: Template | null, apiBasePath = '/api/templates') {
  const data = {
    initialName: '',
    initialKeywords: '',
    initialPattern: '',
    initialRequireFullRead: false,
    initialExpirationHours: '',
    initialElements: [] as TemplateElement[],
    initialPdfSource: null as string | null,
    initialPdfFileName: '',
    initialVersion: undefined as number | undefined,
  };
  if (viewMode !== 'edit' || !template) return data;

  data.initialName = template.name || '';
  data.initialKeywords = template.rules?.map((r) => r.keyword).join(', ') || '';
  data.initialPattern = template.filenamePattern || '';
  data.initialRequireFullRead = template.requireFullRead === true;
  data.initialExpirationHours = template.expirationHours ? String(template.expirationHours) : '';
  data.initialElements = parseSchema(template.schemaJson);
  data.initialVersion = template.version;
  if (template.basePdfPath || template.hasPdf) {
    data.initialPdfSource = `${API_BASE}${apiBasePath}/${template.id}/download`;
    data.initialPdfFileName = template.basePdfPath || `${template.name}.pdf`;
  } else {
    data.initialPdfFileName = 'Sin PDF base';
  }
  return data;
}

/** Un schemaJson dañado no debe tumbar la aplicación: se abre la plantilla sin campos. */
function parseSchema(schemaJson: string | null | undefined): TemplateElement[] {
  try {
    const parsed: unknown = JSON.parse(schemaJson || '[]');
    return Array.isArray(parsed) ? (parsed as TemplateElement[]) : [];
  } catch {
    return [];
  }
}
