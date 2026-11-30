import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import api from '../lib/api';
import { notify } from '../lib/notify';
import { SuperAdminTenantsView } from '../components/superadmin/SuperAdminTenantsView';

vi.mock('../contexts/TenantContext', () => ({ useTenant: () => ({ setTenant: vi.fn() }) }));

const tenant = { id: 't-1', name: 'Cardiología', slug: 'cardio', isActive: true, _count: { documents: 3, users: 2 } };

/** Panel de SuperAdmin: alta y baja de departamentos con las rutas /api/superadmin/tenants. */
describe('SuperAdminTenantsView', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('crea un departamento con POST y recarga la lista', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: [] });
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { ...tenant } });
    render(<SuperAdminTenantsView />);
    fireEvent.click(await screen.findByText('Nuevo Departamento'));
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: ' Cardiología ' } });
    fireEvent.change(screen.getByLabelText('Código'), { target: { value: 'cardio' } });
    fireEvent.change(screen.getByLabelText('Contraseña inicial'), { target: { value: 'inicial-larga-1' } });
    fireEvent.click(screen.getByText('Crear departamento'));
    await waitFor(() => expect(post).toHaveBeenCalledWith(expect.stringMatching(/\/api\/superadmin\/tenants$/), { name: 'Cardiología', slug: 'cardio', password: 'inicial-larga-1' }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });

  it('no envía una contraseña demasiado corta', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [] });
    const post = vi.spyOn(api, 'post');
    const error = vi.spyOn(notify, 'error');
    render(<SuperAdminTenantsView />);
    fireEvent.click(await screen.findByText('Nuevo Departamento'));
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'X' } });
    fireEvent.change(screen.getByLabelText('Código'), { target: { value: 'xx' } });
    fireEvent.change(screen.getByLabelText('Contraseña inicial'), { target: { value: 'corta' } });
    fireEvent.click(screen.getByText('Crear departamento'));
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/al menos 10/));
    expect(post).not.toHaveBeenCalled();
  });

  it('elimina solo si se escribe el código del departamento', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [tenant] });
    const del = vi.spyOn(api, 'delete').mockResolvedValue({ data: { success: true } });
    const prompt = vi.spyOn(window, 'prompt').mockReturnValueOnce('otro').mockReturnValueOnce(null).mockReturnValueOnce('cardio');
    render(<SuperAdminTenantsView />);
    const trash = await screen.findByLabelText('Eliminar Cardiología');

    fireEvent.click(trash); // código equivocado
    fireEvent.click(trash); // cancelado
    expect(del).not.toHaveBeenCalled();

    fireEvent.click(trash);
    await waitFor(() => expect(del).toHaveBeenCalledWith(expect.stringMatching(/\/api\/superadmin\/tenants\/t-1$/)));
    expect(prompt).toHaveBeenCalledTimes(3);
  });

  it('muestra el error del servidor si la baja falla', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [tenant] });
    vi.spyOn(api, 'delete').mockRejectedValue({ isAxiosError: true, response: { status: 400, data: { error: 'No se puede eliminar el departamento por defecto' } } });
    vi.spyOn(window, 'prompt').mockReturnValue('cardio');
    const error = vi.spyOn(notify, 'error');
    render(<SuperAdminTenantsView />);
    fireEvent.click(await screen.findByLabelText('Eliminar Cardiología'));
    await waitFor(() => expect(error).toHaveBeenCalled());
  });

  it('edita un departamento enviando solo lo que cambia', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: [tenant] });
    const put = vi.spyOn(api, 'put').mockResolvedValue({ data: { ...tenant, name: 'Cardiología adultos' } });
    render(<SuperAdminTenantsView />);
    fireEvent.click(await screen.findByLabelText('Editar Cardiología'));
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Cardiología adultos' } });
    fireEvent.change(screen.getByLabelText('Contraseña nueva (opcional)'), { target: { value: 'restablecida-1234' } });
    fireEvent.click(screen.getByText('Guardar cambios'));
    await waitFor(() => expect(put).toHaveBeenCalledWith(expect.stringMatching(/\/api\/superadmin\/tenants\/t-1$/), { name: 'Cardiología adultos', password: 'restablecida-1234' }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });

  it('desactivar pide confirmación; sin cambios no envía nada', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [tenant] });
    const put = vi.spyOn(api, 'put').mockResolvedValue({ data: tenant });
    const info = vi.spyOn(notify, 'info');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<SuperAdminTenantsView />);
    fireEvent.click(await screen.findByLabelText('Editar Cardiología'));
    fireEvent.click(screen.getByText('Guardar cambios'));
    expect(info).toHaveBeenCalledWith('No hay cambios que guardar.');

    fireEvent.click(screen.getByLabelText('Activo'));
    fireEvent.click(screen.getByText('Guardar cambios')); // cancelado
    expect(put).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Guardar cambios'));
    await waitFor(() => expect(put).toHaveBeenCalledWith(expect.stringMatching(/tenants\/t-1$/), { isActive: false }));
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('muestra el error del servidor al editar (p. ej. código en uso)', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [tenant] });
    vi.spyOn(api, 'put').mockRejectedValue({ isAxiosError: true, response: { status: 409, data: { error: 'El código introducido ya está en uso por otro departamento' } } });
    const error = vi.spyOn(notify, 'error');
    render(<SuperAdminTenantsView />);
    fireEvent.click(await screen.findByLabelText('Editar Cardiología'));
    fireEvent.change(screen.getByLabelText('Código'), { target: { value: 'otro' } });
    fireEvent.click(screen.getByText('Guardar cambios'));
    await waitFor(() => expect(error).toHaveBeenCalled());
    expect(screen.getByText('Guardar cambios')).toBeTruthy(); // el formulario sigue abierto
  });
});
