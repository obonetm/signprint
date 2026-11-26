import { useState } from 'react';
import { TemplateList } from '../../components/admin/TemplateList';
import { TemplateEditor } from '../../components/admin/TemplateEditor';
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

  if (viewMode === 'list') {
    return (
      <TemplateList
        onBack={onBack}
        onCreateNew={handleCreateNew}
        onEdit={handleEdit}
      />
    );
  }

  // Pre-procesar datos iniciales si estamos en modo edición
  let initialName = '';
  let initialKeywords = '';
  let initialPattern = '';
  let initialRequireFullRead = false;
  let initialExpirationHours = '';
  let initialElements = [];
  let initialPdfSource = null;
  let initialPdfFileName = '';
  let initialVersion: number | undefined = undefined;

  if (viewMode === 'edit' && templateToEdit) {
    initialName = templateToEdit.name || '';
    initialKeywords = templateToEdit.rules?.map((r) => r.keyword).join(', ') || '';
    initialPattern = templateToEdit.filenamePattern || '';
    initialRequireFullRead = templateToEdit.requireFullRead === true;
    initialExpirationHours = templateToEdit.expirationHours ? String(templateToEdit.expirationHours) : '';
    initialElements = JSON.parse(templateToEdit.schemaJson || '[]');
    initialVersion = templateToEdit.version;

    if (templateToEdit.basePdfPath) {
      initialPdfSource = `${API_BASE}/api/templates/${templateToEdit.id}/download`;
      initialPdfFileName = templateToEdit.basePdfPath;
    } else {
      initialPdfFileName = 'Sin PDF base';
    }
  }

  return (
    <TemplateEditor
      viewMode={viewMode}
      templateId={templateToEdit?.id}
      initialName={initialName}
      initialKeywords={initialKeywords}
      initialPattern={initialPattern}
      initialRequireFullRead={initialRequireFullRead}
      initialExpirationHours={initialExpirationHours}
      initialElements={initialElements}
      initialPdfSource={initialPdfSource}
      initialPdfFileName={initialPdfFileName}
      initialVersion={initialVersion}
      onClose={handleCloseEditor}
    />
  );
}
