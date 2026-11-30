import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import api, { publicApi, totpEnrollmentNotice } from '../lib/api';
import { ROLES } from '../types';
import { SuperAdminLogin } from '../components/auth/SuperAdminLogin';
import { SuperAdminLayout } from '../components/superadmin/SuperAdminLayout';
import { TwoFactorSettings } from '../components/it/TwoFactorSettings';

vi.mock('../contexts/TenantContext', () => ({ useTenant: () => ({ setTenant: vi.fn() }) }));

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const fillLogin = (container: HTMLElement) => {
  const [user, pass] = container.querySelectorAll('input');
  fireEvent.change(user, { target: { value: 'admin' } });
  fireEvent.change(pass, { target: { value: 'secreta-larga-123' } });
  fireEvent.click(screen.getByText('Iniciar Sesión'));
};

describe('Login de SuperAdmin', () => {
  it('entra con usuario y contraseña', async () => {
    const post = vi.spyOn(publicApi, 'post').mockResolvedValue({ data: { token: 't', user: { name: 'Admin', role: ROLES.SUPERADMIN }, mustChangeSecret: false } });
    const onLogin = vi.fn();
    const { container } = render(<SuperAdminLogin onBack={vi.fn()} onLogin={onLogin} />);
    fillLogin(container);
    await waitFor(() => expect(onLogin).toHaveBeenCalledWith('superadmin', ROLES.SUPERADMIN, 'Admin'));
    expect(post).toHaveBeenCalledWith('/api/superadmin/login', { username: 'admin', password: 'secreta-larga-123' });
  });

  it('con TOTP activado pide el código y lo envía como `totp`', async () => {
    const post = vi.spyOn(publicApi, 'post')
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 401, data: { code: 'TOTP_REQUIRED', error: 'x' } } })
      .mockResolvedValue({ data: { token: 't', user: { name: 'Admin', role: ROLES.SUPERADMIN }, mustChangeSecret: false } });
    const onLogin = vi.fn();
    const { container } = render(<SuperAdminLogin onBack={vi.fn()} onLogin={onLogin} />);
    fillLogin(container);
    await screen.findByText('Verificación en dos pasos');
    fireEvent.change(container.querySelector('#totp-code')!, { target: { value: '123456' } });
    fireEvent.click(screen.getByText('Verificar'));
    await waitFor(() => expect(onLogin).toHaveBeenCalled());
    expect(post).toHaveBeenLastCalledWith('/api/superadmin/login', { username: 'admin', password: 'secreta-larga-123', totp: '123456' });
  });

  it('con la contraseña inicial obliga a cambiarla antes de entrar', async () => {
    vi.spyOn(publicApi, 'post').mockResolvedValue({ data: { token: 't', user: { name: 'Admin', role: ROLES.SUPERADMIN }, mustChangeSecret: true } });
    const onLogin = vi.fn();
    const { container } = render(<SuperAdminLogin onBack={vi.fn()} onLogin={onLogin} />);
    fillLogin(container);
    expect(await screen.findByText('Cambie la contraseña de administración')).toBeTruthy();
    expect(onLogin).not.toHaveBeenCalled();
  });
});

describe('Verificación en dos pasos de SuperAdmin', () => {
  it('usa las rutas de SuperAdmin y confirma la baja con la contraseña', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: { enabled: true, enabledAt: null, backupCodesLeft: 8, required: false } });
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });
    render(<TwoFactorSettings account="superadmin" />);
    fireEvent.change(await screen.findByLabelText('Contraseña'), { target: { value: 'secreta-larga-123' } });
    fireEvent.change(screen.getByLabelText('Código actual'), { target: { value: '123456' } });
    fireEvent.click(screen.getByText('Desactivar'));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/superadmin/me/totp/disable', { password: 'secreta-larga-123', code: '123456' }));
    expect(get).toHaveBeenCalledWith('/api/superadmin/me/totp');
  });

  it('SuperAdmin regenera sus códigos de respaldo con la contraseña y los muestra', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: { enabled: true, enabledAt: null, backupCodesLeft: 1, required: true } });
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { backupCodes: ['abcd-efgh', 'ijkl-mnop'] } });
    render(<TwoFactorSettings account="superadmin" />);
    fireEvent.change(await screen.findByLabelText('Contraseña'), { target: { value: 'secreta-larga-123' } });
    fireEvent.change(screen.getByLabelText('Código actual'), { target: { value: '123456' } });
    expect(screen.queryByText('Desactivar')).toBeNull(); // obligatoria: no se puede desactivar
    fireEvent.click(screen.getByText('Nuevos códigos de respaldo'));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/superadmin/me/totp/backup-codes', { password: 'secreta-larga-123', code: '123456' }));
    expect(await screen.findByText('abcd-efgh')).toBeTruthy();
  });

  it('ADR-0018: sin cuenta indicada es la del SuperAdmin (ya no hay perfiles IT de departamento)', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: { enabled: true, enabledAt: null, backupCodesLeft: 8, required: false } });
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { backupCodes: ['a'] } });
    render(<TwoFactorSettings />);
    fireEvent.change(await screen.findByLabelText('Contraseña'), { target: { value: 'secreta-larga-123' } });
    fireEvent.change(screen.getByLabelText('Código actual'), { target: { value: '123456' } });
    fireEvent.click(screen.getByText('Nuevos códigos de respaldo'));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/superadmin/me/totp/backup-codes', { password: 'secreta-larga-123', code: '123456' }));
  });

  it('el panel abre «Seguridad» si la 2FA es obligatoria y la cuenta no la tiene', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (url: string) => (
      url.endsWith('/me/totp') ? { data: { enabled: false, enabledAt: null, backupCodesLeft: 0, required: true } } : { data: [] }
    ));
    render(<SuperAdminLayout onLogout={vi.fn()} loggedOperatorName="Admin" />);
    expect(await screen.findByText(/Obligatoria en esta instalación/)).toBeTruthy();
    expect(screen.getByText('Configurar')).toBeTruthy();
  });

  it('el aviso del 403 lleva a cada cuenta a su pantalla', () => {
    expect(totpEnrollmentNotice(ROLES.SUPERADMIN)).toContain('«Seguridad» del panel de SuperAdmin');
    expect(totpEnrollmentNotice(ROLES.IT)).toContain('Configuración → Seguridad y Firma');
  });
});
