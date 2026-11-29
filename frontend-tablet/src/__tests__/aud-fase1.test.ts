import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/api', () => ({ API_BASE: '', default: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));
// Solo se usan sus tipos; el módulo real configura el worker de pdf.js, que no hace falta aquí
vi.mock('../features/templates/components/TemplatePdfCanvas', () => ({}));

import { useIdleTimer } from '../hooks/useIdleTimer';
import { useTemplateEditor, type UseTemplateEditorProps } from '../features/templates/hooks/useTemplateEditor';
import { initialEditorData } from '../pages/it/TemplateBuilder';
import type { Template } from '../types';

/** Regresiones de la fase 1 de AUDITORIA.md (ROB-5 y ROB-6). Ambas fallan con el código anterior. */

describe('ROB-5 · useIdleTimer vence aunque el componente se vuelva a renderizar', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('el aviso no reinicia la cuenta y se llama al onTimeout más reciente', () => {
    const calls: string[] = [];
    // Como en useDocumentEditor: un callback nuevo en cada render
    const { result, rerender } = renderHook(({ tag }) => useIdleTimer({
      timeoutSeconds: 60,
      warningSeconds: 5,
      onTimeout: () => { calls.push(tag); },
    }), { initialProps: { tag: 'render-1' } });

    act(() => { vi.advanceTimersByTime(60_000); });
    expect(result.current.isWarning).toBe(true);

    // El aviso provoca un render del editor (y con él, un onTimeout nuevo)
    rerender({ tag: 'render-2' });
    expect(result.current.isWarning).toBe(true);

    act(() => { vi.advanceTimersByTime(5_000); });
    expect(calls).toEqual(['render-2']);
  });

  it('la actividad del usuario sí reinicia la cuenta', () => {
    const onTimeout = vi.fn();
    const { result } = renderHook(() => useIdleTimer({ timeoutSeconds: 60, warningSeconds: 5, onTimeout }));
    act(() => { vi.advanceTimersByTime(59_000); });
    act(() => { window.dispatchEvent(new Event('touchstart')); });
    act(() => { vi.advanceTimersByTime(59_000); });
    expect(result.current.isWarning).toBe(false);
    act(() => { vi.advanceTimersByTime(6_000); });
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });
});

describe('ROB-6 · el editor de plantillas conserva las ediciones sin guardar', () => {
  const element = { id: 'f1', type: 'firma', x: 10, y: 10, width: 180, height: 60, page: 1 };
  const props = (over: Partial<UseTemplateEditorProps> = {}): UseTemplateEditorProps => ({
    viewMode: 'edit',
    templateId: 'tpl-1',
    initialName: 'Consentimiento',
    // Un array NUEVO en cada render del padre, como hacía TemplateBuilder
    initialElements: [{ ...element }] as UseTemplateEditorProps['initialElements'],
    onClose: () => undefined,
    ...over,
  });

  it('un nuevo render del padre (p. ej. por un evento de socket) no resetea el formulario', () => {
    const { result, rerender } = renderHook((p: UseTemplateEditorProps) => useTemplateEditor(p), { initialProps: props() });
    act(() => { result.current.setTemplateName('Consentimiento (editado)'); });
    rerender(props());
    expect(result.current.templateName).toBe('Consentimiento (editado)');
  });

  it('cambiar de plantilla sí carga sus valores', () => {
    const { result, rerender } = renderHook((p: UseTemplateEditorProps) => useTemplateEditor(p), { initialProps: props() });
    act(() => { result.current.setTemplateName('sin guardar'); });
    rerender(props({ templateId: 'tpl-2', initialName: 'Otra plantilla' }));
    expect(result.current.templateName).toBe('Otra plantilla');
  });

  it('un schemaJson dañado abre la plantilla sin campos en lugar de tumbar la aplicación', () => {
    const template = { id: 'tpl-x', name: 'Rota', schemaJson: '{no es json', rules: [] } as unknown as Template;
    expect(initialEditorData('edit', template).initialElements).toEqual([]);
    expect(initialEditorData('edit', { ...template, schemaJson: '{"a":1}' } as Template).initialElements).toEqual([]);
  });
});
