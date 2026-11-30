import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.fn();
const post = vi.fn();
vi.mock('../lib/api', () => ({ API_BASE: '', publicApi: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) } }));

import { FirstRunSetup } from '../components/auth/FirstRunSetup';

/** T-09.1: configuración inicial /setup en la tablet. */
const fill = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const fillValid = () => {
  fill(/Token de configuración/, 'a'.repeat(64));
  fill(/^Usuario/, 'jefa-it');
  fill(/^Contraseña \(mínimo 12/, 'SuperAdmin-Fuerte-9183');
  fill(/Repita la contraseña/, 'SuperAdmin-Fuerte-9183');
  fill(/Contraseña del departamento/, 'Departamento-7741-x');
  fill(/PIN del perfil IT/, '583920');
};

describe('T-09.1 · FirstRunSetup', () => {
  beforeEach(() => { get.mockReset(); post.mockReset(); });
  afterEach(cleanup);

  it('si /api/setup responde 404 dice que no está disponible y no muestra el formulario', async () => {
    get.mockRejectedValue({ response: { status: 404 } });
    render(<FirstRunSetup onDone={() => {}} />);
    expect(await screen.findByText(/no está disponible/)).toBeTruthy();
    expect(screen.queryByLabelText(/Token de configuración/)).toBeNull();
  });

  it('no envía nada si las contraseñas del SuperAdmin no coinciden', async () => {
    get.mockResolvedValue({ data: { available: true, expiresAt: new Date(Date.now() + 3_600_000).toISOString() } });
    render(<FirstRunSetup onDone={() => {}} />);
    await screen.findByLabelText(/Token de configuración/);
    fillValid();
    fill(/Repita la contraseña/, 'Otra-Distinta-0001');
    fireEvent.click(screen.getByRole('button', { name: /Completar configuración/ }));
    expect(await screen.findByText(/no coinciden/)).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it('envía los datos sin la repetición y, al terminar, ofrece ir al acceso global', async () => {
    get.mockResolvedValue({ data: { available: true, expiresAt: new Date(Date.now() + 3_600_000).toISOString() } });
    post.mockResolvedValue({ data: { ok: true, username: 'jefa-it' } });
    const onDone = vi.fn();
    render(<FirstRunSetup onDone={onDone} />);
    await screen.findByLabelText(/Token de configuración/);
    fillValid();
    fireEvent.click(screen.getByRole('button', { name: /Completar configuración/ }));

    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledWith('/api/setup', {
      token: 'a'.repeat(64), username: 'jefa-it', password: 'SuperAdmin-Fuerte-9183', tenantPassword: 'Departamento-7741-x', itPin: '583920',
    });
    fireEvent.click(await screen.findByRole('button', { name: /Ir al acceso global/ }));
    expect(onDone).toHaveBeenCalled();
  });
});
