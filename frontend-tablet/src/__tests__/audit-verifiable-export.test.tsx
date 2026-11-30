import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import api from '../lib/api';
import { AuditLogViewer } from '../components/it/AuditLogViewer';

/** ADR-0020 (T-08.4): la pantalla de auditoría descarga la exportación verificable para tools/audit-verify. */

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('AuditLogViewer · exportación verificable', () => {
  it('descarga /api/audit/export.json entera (sin los filtros de la lista)', async () => {
    const get = vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
      if (url === '/api/audit') return { data: { items: [], total: 0, page: 1, pageSize: 50 } };
      if (url === '/api/audit/verify') return { data: { ok: true, checked: 0, total: 0, firstBroken: null } };
      if (url === '/api/audit/event-types') return { data: [] };
      return { data: new Blob(['{}']), headers: {} };
    });
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    render(<AuditLogViewer />);
    fireEvent.click(await screen.findByText('Exportación verificable'));
    await waitFor(() => expect(get).toHaveBeenCalledWith('/api/audit/export.json', { responseType: 'blob' }));
    expect(URL.createObjectURL).toHaveBeenCalled();
  });
});
