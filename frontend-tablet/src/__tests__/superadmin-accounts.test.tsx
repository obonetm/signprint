import { describe, expect, it, vi, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import api from '../lib/api';
import { SuperAdminAccountsView, type SuperAdminAccount } from '../components/superadmin/SuperAdminAccountsView';

/** ADR-0018: cuentas SuperAdmin, una por técnico; nunca acciones sobre la propia. */

const account = (over: Partial<SuperAdminAccount>): SuperAdminAccount => ({
  id: 'id', username: 'u', name: 'N', isActive: true, mustChangeSecret: false, twoFactorEnabled: false, isSelf: false, ...over,
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('SuperAdminAccountsView', () => {
  it('lista las cuentas y no ofrece acciones sobre la propia', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [account({ id: '1', username: 'ana', isSelf: true }), account({ id: '2', username: 'luis', twoFactorEnabled: true })] });
    render(<SuperAdminAccountsView />);
    const own = await screen.findByText('ana');
    expect(own.closest('tr')?.textContent).toContain('Su cuenta');
    const other = screen.getByText('luis').closest('tr')!;
    expect(other.textContent).toContain('Desactivar');
    expect(other.textContent).toContain('Quitar verificación en dos pasos');
  });

  it('crea una cuenta con usuario, nombre y contraseña inicial', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [] });
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });
    render(<SuperAdminAccountsView />);
    fireEvent.change(await screen.findByLabelText('Usuario'), { target: { value: 'marta' } });
    fireEvent.change(screen.getByLabelText('Nombre y apellidos'), { target: { value: 'Marta Ruiz' } });
    fireEvent.change(screen.getByLabelText('Contraseña inicial'), { target: { value: 'Inicial-Marta-123' } });
    fireEvent.click(screen.getByText('Crear cuenta'));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/superadmin/admins', { username: 'marta', name: 'Marta Ruiz', password: 'Inicial-Marta-123' }));
  });

  it('desactivar pide confirmación y envía isActive: false', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [account({ id: '2', username: 'luis' })] });
    const patch = vi.spyOn(api, 'patch').mockResolvedValue({ data: {} });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<SuperAdminAccountsView />);
    fireEvent.click(await screen.findByText('Desactivar'));
    await waitFor(() => expect(patch).toHaveBeenCalledWith('/api/superadmin/admins/2', { isActive: false }));
  });

  it('si la carga falla, muestra el error y «Reintentar»', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(new Error('caído'));
    render(<SuperAdminAccountsView />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('Reintentar')).toBeTruthy();
  });
});
