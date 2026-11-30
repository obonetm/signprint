import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import api from '../lib/api';
import { sessionStore } from '../lib/session';
import { AgentKeySettings } from '../components/it/AgentKeySettings';

/** ADR-0019: el agente se instala con el ID del departamento y la clave del agente; IT ve el ID en el panel. */
describe('AgentKeySettings', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); sessionStore.remove('current_tenant_id'); });

  it('muestra el ID del departamento que pide el MSI (TENANT_ID)', async () => {
    sessionStore.set('current_tenant_id', '6f1c2d3e-0000-4000-8000-000000000001');
    vi.spyOn(api, 'get').mockResolvedValue({ data: { configured: true } });
    render(<AgentKeySettings />);
    expect((await screen.findByTestId('agent-tenant-id')).textContent).toContain('6f1c2d3e-0000-4000-8000-000000000001');
    expect(screen.getByText('Generar nueva clave')).toBeTruthy();
  });
});
