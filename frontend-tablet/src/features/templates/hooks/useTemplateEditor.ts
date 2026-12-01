import { useState, useEffect, useCallback, useRef } from 'react';
import api, { API_BASE } from '../../../lib/api';
import { TemplateElement, ElementType } from '../components/TemplatePdfCanvas';
import { apiErrorMessage } from '../../../lib/api-error';


/** Tamaño inicial (en el lienzo de 800 px) de cada tipo de campo. */
const DEFAULT_SIZE: Record<ElementType, [number, number]> = {
  firma: [180, 60],
  iniciales: [80, 40],
  texto: [200, 40],
  numero: [100, 40],
  fecha: [120, 30],
  nombre: [220, 30],
  checkbox: [24, 24],
  radio: [24, 24],
  desplegable: [180, 40],
};

export interface UseTemplateEditorProps {
  viewMode: 'create' | 'edit';
  templateId?: string | null;
  /** Ruta base de la API de plantillas (departamento: /api/templates; globales: /api/superadmin/templates). */
  apiBasePath?: string;
  /** Si true, permite sustituir el PDF base al editar enviando multipart cuando se selecciona un archivo nuevo. */
  allowPdfReplaceOnEdit?: boolean;
  initialName?: string;
  initialKeywords?: string;
  initialPattern?: string;
  /** B3: lectura obligatoria del documento completo antes de firmar */
  initialRequireFullRead?: boolean;
  /** B6: horas de caducidad ('' = por defecto) */
  initialExpirationHours?: string;
  initialElements?: TemplateElement[];
  initialPdfSource?: string | null;
  initialPdfFileName?: string;
  initialVersion?: number;
  onClose: () => void;
}

export function useTemplateEditor({
  viewMode,
  templateId,
  apiBasePath = '/api/templates',
  allowPdfReplaceOnEdit = false,
  initialName = '',
  initialKeywords = '',
  initialPattern = '',
  initialRequireFullRead = false,
  initialExpirationHours = '',
  initialElements = [],
  initialPdfSource = null,
  initialPdfFileName = '',
  initialVersion,
  onClose
}: UseTemplateEditorProps) {
  const [templateName, setTemplateName] = useState(initialName);
  const [keywords, setKeywords] = useState(initialKeywords);
  const [filenamePattern, setFilenamePattern] = useState(initialPattern);
  const [requireFullRead, setRequireFullRead] = useState(initialRequireFullRead);
  const [expirationHours, setExpirationHours] = useState(initialExpirationHours);
  const [elements, setElements] = useState<TemplateElement[]>(initialElements);
  
  const [pdfSource, setPdfSource] = useState<File | string | null>(initialPdfSource);
  const [pdfFileName, setPdfFileName] = useState<string>(initialPdfFileName);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [version, setVersion] = useState<number | undefined>(initialVersion);

  const [isSaving, setIsSaving] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Valores iniciales más recientes, para el reseteo de abajo (se actualiza antes porque los efectos corren en orden)
  const initialRef = useRef({ initialName, initialKeywords, initialPattern, initialRequireFullRead, initialExpirationHours, initialElements, initialPdfSource, initialPdfFileName, initialVersion });
  useEffect(() => {
    initialRef.current = { initialName, initialKeywords, initialPattern, initialRequireFullRead, initialExpirationHours, initialElements, initialPdfSource, initialPdfFileName, initialVersion };
  });

  // Sincronizar los valores iniciales SOLO al cambiar de plantilla o de modo. Si dependiera de los propios
  // valores, un array `initialElements` nuevo en cada render del padre borraría las ediciones sin guardar.
  useEffect(() => {
    const init = initialRef.current;
    setTemplateName(init.initialName);
    setKeywords(init.initialKeywords);
    setFilenamePattern(init.initialPattern);
    setRequireFullRead(init.initialRequireFullRead);
    setExpirationHours(init.initialExpirationHours);
    setElements(init.initialElements);
    setPdfSource(init.initialPdfSource);
    setPdfFileName(init.initialPdfFileName);
    setCurrentPage(1);
    setVersion(init.initialVersion);
    setSuccessMsg('');
    setErrorMsg('');
  }, [viewMode, templateId]);

  const handleFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];
      setPdfSource(file);
      setPdfFileName(file.name);
      if (viewMode === 'create') {
        setElements([]); // Reseteamos al cambiar el PDF solo en creación
      }
    }
  }, [viewMode]);

  const addElement = useCallback((type: ElementType) => {
    const [width, height] = DEFAULT_SIZE[type];
    const id = crypto.randomUUID();
    const newEl: TemplateElement = {
      id,
      type,
      x: 50,
      y: 50,
      width,
      height,
      page: currentPage,
      // B2: valores de partida para que el campo sea válido desde el principio
      ...(type === 'desplegable' ? { options: ['Sí', 'No'] } : {}),
      ...(type === 'radio' ? { group: 'grupo-1', value: `Opción ${id.slice(0, 4)}` } : {}),
      ...(type === 'nombre' ? { signerRole: 'PATIENT' as const } : {}),
    };
    setElements(prev => [...prev, newEl]);
  }, [currentPage]);

  const updateElement = useCallback((id: string, partial: Partial<TemplateElement>) => {
    setElements(prev => prev.map(el => el.id === id ? { ...el, ...partial } : el));
  }, []);

  const removeElement = useCallback((id: string) => {
    setElements(prev => prev.filter(el => el.id !== id));
  }, []);

  const handleSave = useCallback(async () => {
    if (!templateName.trim()) {
      setErrorMsg('El nombre de la plantilla es obligatorio.');
      return;
    }
    if (elements.length === 0) {
      setErrorMsg('Debes añadir al menos un elemento a la plantilla.');
      return;
    }

    setIsSaving(true);
    setErrorMsg('');
    setSuccessMsg('');

    const schemaJson = JSON.stringify(elements);
    const buildFormData = (includeVersion: boolean) => {
      const formData = new FormData();
      formData.append('name', templateName);
      formData.append('keywords', keywords);
      formData.append('filenamePattern', filenamePattern);
      formData.append('schemaJson', schemaJson);
      formData.append('requireFullRead', String(requireFullRead));
      formData.append('expirationHours', expirationHours.trim());
      if (includeVersion && version !== undefined) {
        formData.append('version', String(version));
      }
      if (pdfSource instanceof File) {
        formData.append('pdf', pdfSource);
      }
      return formData;
    };

    try {
      if (viewMode === 'create') {
        await api.post(`${API_BASE}${apiBasePath}`, buildFormData(false), {
          headers: { 'Content-Type': 'multipart/form-data' }
        });
      } else if (allowPdfReplaceOnEdit && pdfSource instanceof File) {
        await api.put(`${API_BASE}${apiBasePath}/${templateId}`, buildFormData(true), {
          headers: { 'Content-Type': 'multipart/form-data' }
        });
      } else {
        await api.put(`${API_BASE}${apiBasePath}/${templateId}`, {
          name: templateName,
          keywords,
          filenamePattern,
          schemaJson,
          requireFullRead,
          expirationHours: expirationHours.trim() === '' ? null : expirationHours.trim(),
          version // OCC support
        });
      }

      setSuccessMsg('Plantilla guardada exitosamente.');
      setTimeout(() => {
        onClose();
      }, 1500);
    } catch (error: unknown) {
      console.error('Error saving template:', error);
      setErrorMsg(apiErrorMessage(error, 'Error al guardar la plantilla.'));
    } finally {
      setIsSaving(false);
    }
  }, [templateName, elements, viewMode, apiBasePath, allowPdfReplaceOnEdit, keywords, filenamePattern, requireFullRead, expirationHours, pdfSource, templateId, version, onClose]);

  return {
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
  };
}
