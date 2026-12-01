import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import api from '../lib/api';

vi.mock('../features/templates/components/TemplatePdfCanvas', () => ({
  TemplatePdfCanvas: () => <div data-testid="mock-pdf-canvas" />,
}));

import { SuperAdminGlobalTemplatesView } from '../components/superadmin/SuperAdminGlobalTemplatesView';
import { GlobalTemplateImport } from '../components/it/GlobalTemplateImport';

const tenantId = '11111111-1111-4111-8111-111111111111';
const published = { id: 'g-1', name: 'Anestesia', filenamePattern: null, createdAt: '2026-11-01T10:00:00Z', hasPdf: true };
const own = { id: 't-1', name: 'Consentimiento quirúrgico', filenamePattern: null, createdAt: '2026-11-02T10:00:00Z', hasPdf: true };

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/** Plantillas globales: SuperAdmin crea, edita, publica y retira; la administración del departamento importa copia. */
describe('Plantillas globales · SuperAdmin', () => {
  const mockGets = () => vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
    if (url === '/api/superadmin/templates') return { data: [published] };
    if (url === '/api/superadmin/templates/g-1') {
      return {
        data: {
          ...published,
          schemaJson: JSON.stringify([{ id: 'f1', type: 'firma', x: 50, y: 50, width: 180, height: 60, page: 1 }]),
          requireFullRead: true,
          expirationHours: 24,
          version: 1,
          rules: [{ keyword: 'anestesia' }],
        },
      };
    }
    if (url === '/api/superadmin/tenants') return { data: [{ id: tenantId, name: 'Cirugía', slug: 'cirugia', isActive: true }] };
    if (url === `/api/superadmin/tenants/${tenantId}/templates`) return { data: [own] };
    throw new Error(`GET inesperado: ${url}`);
  });

  it('publica una plantilla del departamento elegido', async () => {
    mockGets();
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { ...own, id: 'g-2' } });
    render(<SuperAdminGlobalTemplatesView />);
    expect(await screen.findByText('Anestesia')).toBeTruthy();
    await screen.findByRole('option', { name: 'Cirugía' });
    fireEvent.change(screen.getByLabelText('Departamento'), { target: { value: tenantId } });
    fireEvent.click(await screen.findByLabelText('Publicar Consentimiento quirúrgico'));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/superadmin/templates', { tenantId, templateId: 't-1' }));
    expect(await screen.findAllByText('Consentimiento quirúrgico')).toHaveLength(2); // en la lista global y en la del departamento
  });

  it('retira una plantilla global tras confirmarlo', async () => {
    mockGets();
    const del = vi.spyOn(api, 'delete').mockResolvedValue({ data: null });
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<SuperAdminGlobalTemplatesView />);
    const button = await screen.findByLabelText('Retirar Anestesia');
    fireEvent.click(button);
    expect(del).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(del).toHaveBeenCalledWith('/api/superadmin/templates/g-1'));
    await waitFor(() => expect(screen.queryByText('Anestesia')).toBeNull());
  });

  it('si la carga falla, ofrece reintentar', async () => {
    const get = vi.spyOn(api, 'get').mockRejectedValueOnce(new Error('caído')).mockResolvedValue({ data: [] });
    render(<SuperAdminGlobalTemplatesView />);
    fireEvent.click(await screen.findByText('Reintentar'));
    expect(await screen.findByText(/Todavía no hay plantillas globales/)).toBeTruthy();
    expect(get).toHaveBeenCalledWith('/api/superadmin/templates');
  });

  it('abre el editor completo al crear una plantilla global nueva', async () => {
    mockGets();
    render(<SuperAdminGlobalTemplatesView />);
    fireEvent.click(await screen.findByText('Crear nueva'));
    expect(await screen.findByText('Nueva Plantilla')).toBeTruthy();
    expect(screen.getByText('Lectura obligatoria')).toBeTruthy();
    expect(screen.getByLabelText('Caducidad (horas sin firmar)')).toBeTruthy();
  });

  it('carga los datos de la plantilla global y abre el editor al pulsar Editar', async () => {
    mockGets();
    render(<SuperAdminGlobalTemplatesView />);
    fireEvent.click(await screen.findByLabelText('Editar Anestesia'));
    expect(await screen.findByText('Editar Plantilla')).toBeTruthy();
    expect((screen.getByDisplayValue('Anestesia') as HTMLInputElement).value).toBe('Anestesia');
    expect((screen.getByDisplayValue('anestesia') as HTMLInputElement).value).toBe('anestesia');
    expect((screen.getByDisplayValue('24') as HTMLInputElement).value).toBe('24');
  });
});

describe('Plantillas globales · importación de IT', () => {
  it('importa la plantilla elegida y avisa para recargar la lista', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [published] });
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { id: 'nueva' } });
    const onImported = vi.fn();
    render(<GlobalTemplateImport onClose={vi.fn()} onImported={onImported} />);
    fireEvent.click(await screen.findByLabelText('Importar Anestesia'));
    await waitFor(() => expect(onImported).toHaveBeenCalled());
    expect(post).toHaveBeenCalledWith('/api/templates/import-global', { globalTemplateId: 'g-1' });
  });

  it('sin plantillas publicadas lo dice', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [] });
    render(<GlobalTemplateImport onClose={vi.fn()} onImported={vi.fn()} />);
    expect(await screen.findByText('No hay plantillas globales publicadas.')).toBeTruthy();
  });
});
