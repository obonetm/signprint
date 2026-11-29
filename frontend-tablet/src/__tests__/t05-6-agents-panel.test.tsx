import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import api from '../lib/api';
import { AgentsPanel, type AgentRow } from '../components/it/AgentsPanel';

/** T-05.6: panel de agentes del departamento (lista, código de registro, revocación y alerta de 24 h). */
const row = (over: Partial<AgentRow>): AgentRow => ({
  id: 'a1', hostname: 'PC-URGENCIAS-01', status: 'ACTIVE', agentVersion: '1.2.3', lastSeenAt: '2026-12-02T09:00:00Z',
  createdAt: '2026-11-01T09:00:00Z', certNotAfter: '2027-11-01T09:00:00Z', revokedAt: null, offline: false, alert: false, ...over,
});

describe('AgentsPanel', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('lista los agentes con estado, última conexión y versión', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [row({}), row({ id: 'a2', hostname: 'PC-VIEJO', status: 'REVOKED', agentVersion: null })] });
    render(<AgentsPanel />);
    expect(await screen.findByText('PC-URGENCIAS-01')).toBeTruthy();
    expect(screen.getByText('1.2.3')).toBeTruthy();
    expect(screen.getByText('Revocado')).toBeTruthy();
    // el revocado no ofrece revocar de nuevo
    expect(screen.queryByLabelText('Revocar PC-VIEJO')).toBeNull();
  });

  it('avisa de los agentes que llevan más de 24 h sin conectar en horario laboral', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [row({ hostname: 'PC-CAIDO', offline: true, alert: true })] });
    render(<AgentsPanel />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/PC-CAIDO/);
  });

  it('sin alerta fuera de horario aunque haya un agente desconectado', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [row({ offline: true, alert: false })] });
    render(<AgentsPanel />);
    await screen.findByText('PC-URGENCIAS-01');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/Sin conexión/)).toBeTruthy();
  });

  it('genera un código de registro y lo muestra una sola vez', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [] });
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { code: 'ABCD-EFGH-JKMN-PQRS', expiresAt: '2026-12-02T10:15:00Z' } });
    render(<AgentsPanel />);
    fireEvent.click(await screen.findByText('Generar código de registro'));
    expect(await screen.findByText('ABCD-EFGH-JKMN-PQRS')).toBeTruthy();
    expect(post).toHaveBeenCalledWith('/api/v1/agents/enrollment-codes');
  });

  it('revoca un agente tras confirmar y recarga la lista', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: [row({})] });
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<AgentsPanel />);
    fireEvent.click(await screen.findByLabelText('Revocar PC-URGENCIAS-01'));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/settings/agents/a1/revoke'));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });

  it('no revoca si se cancela la confirmación', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [row({})] });
    const post = vi.spyOn(api, 'post');
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<AgentsPanel />);
    fireEvent.click(await screen.findByLabelText('Revocar PC-URGENCIAS-01'));
    expect(post).not.toHaveBeenCalled();
  });
});