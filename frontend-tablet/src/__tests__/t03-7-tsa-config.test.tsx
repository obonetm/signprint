import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import api from '../lib/api';
import { parseTsaStatus, tsaWarning } from '../lib/tsa-status';
import { draftFromView, draftProblem, draftToInput, emptyDraft, formatFingerprint, moveDraft, type TsaConfigView } from '../lib/tsa-config';
import { lateTimestampText, TIMESTAMP_TEXT } from '../lib/verification';
import { SuperAdminTsaView } from '../components/superadmin/SuperAdminTsaView';

/** T-03.7 (ADR-0017): TSA configurable desde la pantalla de SuperAdmin y aviso a IT mientras no haya TSA. */
describe('T-03.7 · aviso de TSA en el panel de IT', () => {
  it('lee `sealing.tsa` y tolera respuestas sin él', () => {
    expect(parseTsaStatus({ sealing: { tsa: { configured: false, documentsWithoutTimestamp: 2 } } })).toEqual({ configured: false, documentsWithoutTimestamp: 2 });
    expect(parseTsaStatus({ sealing: { tsa: { configured: 'no', documentsWithoutTimestamp: -1 } } })).toEqual({ configured: null, documentsWithoutTimestamp: null });
    expect(parseTsaStatus({ sealing: { testCertificate: false } })).toBeNull(); // backend anterior a ADR-0017
    expect(parseTsaStatus(null)).toBeNull();
  });

  it('avisa sin TSA y mientras queden documentos sin sello; con TSA y sin pendientes, nada', () => {
    expect(tsaWarning({ configured: false, documentsWithoutTimestamp: 0 })).toMatch(/No hay servicio de sellado de tiempo.*SuperAdmin/);
    expect(tsaWarning({ configured: false, documentsWithoutTimestamp: 1 })).toContain('1 documento de este departamento está sin sello de tiempo');
    expect(tsaWarning({ configured: true, documentsWithoutTimestamp: 3 })).toContain('3 documentos de este departamento están sin sello de tiempo');
    expect(tsaWarning({ configured: true, documentsWithoutTimestamp: 0 })).toBeNull();
    expect(tsaWarning({ configured: null, documentsWithoutTimestamp: 0 })).toBeNull(); // no se sabe (motor caído): sin falsa alarma
  });

  it('la verificación explica el sello posterior y el sellado sin TSA', () => {
    expect(lateTimestampText('01/12/2026')).toContain('no la hora de la firma');
    expect(TIMESTAMP_TEXT.DISABLED).toContain('fecha es la del servidor');
  });
});

describe('T-03.7 · reglas de la pantalla «Sello de tiempo»', () => {
  const saved = { id: 'b6a1c1c0-0000-4000-8000-000000000001', url: 'https://tsa.example/tsr', auth: 'basic' as const, username: 'h', headerName: null, passwordSet: true, headerValueSet: false, clientCertSet: false };

  it('exige lo que necesita cada autenticación, salvo los secretos ya guardados', () => {
    expect(draftProblem({ ...emptyDraft(), url: 'http://tsa.example' })).toMatch(/https/);
    expect(draftProblem({ ...emptyDraft(), url: 'https://tsa.example/tsr', auth: 'basic', username: 'u' })).toMatch(/contraseña/);
    expect(draftProblem(draftFromView(saved))).toBeNull(); // contraseña guardada: se puede dejar en blanco
    expect(draftProblem({ ...draftFromView(saved), auth: 'header', headerName: 'X-Api-Key' })).toMatch(/valor/); // al cambiar de tipo, no se conserva
    expect(draftProblem({ ...emptyDraft(), url: 'https://tsa.example/tsr', auth: 'header', headerName: 'Host', headerValue: 'x' })).toMatch(/cabecera/);
    expect(draftProblem({ ...emptyDraft(), url: 'https://tsa.example/tsr', auth: 'client_cert' })).toMatch(/\.p12/);
  });

  it('solo envía los campos de su tipo y no envía secretos vacíos', () => {
    expect(draftToInput(draftFromView(saved))).toEqual({ id: saved.id, url: saved.url, auth: 'basic', username: 'h' });
    expect(draftToInput({ ...emptyDraft(), url: 'https://t.example', auth: 'header', headerName: 'Authorization', headerValue: 'Bearer x', username: 'sobra' }))
      .toEqual({ url: 'https://t.example', auth: 'header', headerName: 'Authorization', headerValue: 'Bearer x' });
  });

  it('ordena las TSA y formatea la huella para cotejarla', () => {
    expect(moveDraft(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(moveDraft(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
    expect(formatFingerprint('ab12cd34ef')).toBe('AB12 CD34 EF');
  });
});

describe('SuperAdminTsaView', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });
  const empty: TsaConfigView = { tsas: [], roots: [], version: 0, updatedAt: null };

  it('sin TSA avisa de que se sella sin sello de tiempo; añade, prueba y confirma la raíz', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: empty });
    const post = vi.spyOn(api, 'post').mockImplementation(async (url: string) => {
      if (url.endsWith('/test')) {
        return { data: { ok: true, url: 'https://tsa.example/tsr', trusted: true, tsaCertificate: { subject: 'TSA Ejemplo' },
          root: { subject: 'Raíz Ejemplo', sha256: 'a'.repeat(64), pem: '-----BEGIN CERTIFICATE-----\nX\n-----END CERTIFICATE-----' }, rootConfirmed: false } };
      }
      return { data: { ...empty, version: 1, roots: [{ sha256: 'a'.repeat(64), subject: 'Raíz Ejemplo', notAfter: '2035-01-01T00:00:00Z' }] } };
    });
    render(<SuperAdminTsaView />);
    expect((await screen.findByRole('status')).textContent).toMatch(/sin sello de tiempo/);

    fireEvent.click(screen.getByText('Añadir TSA'));
    fireEvent.change(screen.getByLabelText('URL de la TSA (RFC 3161)'), { target: { value: 'https://tsa.example/tsr' } });
    fireEvent.click(screen.getByText('Probar conexión'));
    expect(await screen.findByText('Raíz Ejemplo')).toBeTruthy();
    expect(post).toHaveBeenCalledWith('/api/superadmin/tsa/test', { url: 'https://tsa.example/tsr', auth: 'none' });

    fireEvent.click(screen.getByText('Confirmar esta raíz'));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/superadmin/tsa/roots', expect.objectContaining({ version: 0 })));
    expect(await screen.findByText('Raíz confirmada.')).toBeTruthy();
  });

  it('si la carga falla, ofrece reintentar en lugar de quedarse cargando', async () => {
    const get = vi.spyOn(api, 'get')
      .mockRejectedValueOnce(new Error('caído'))
      .mockResolvedValue({ data: empty });
    render(<SuperAdminTsaView />);
    fireEvent.click(await screen.findByText('Reintentar'));
    expect(await screen.findByText('Añadir TSA')).toBeTruthy();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('guarda la lista con la versión leída', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: empty });
    const put = vi.spyOn(api, 'put').mockResolvedValue({ data: { ...empty, version: 1, tsas: [{ ...{ id: 'x', url: 'https://tsa.example/tsr', auth: 'none', username: null, headerName: null, passwordSet: false, headerValueSet: false, clientCertSet: false } }] } });
    render(<SuperAdminTsaView />);
    fireEvent.click(await screen.findByText('Añadir TSA'));
    fireEvent.change(screen.getByLabelText('URL de la TSA (RFC 3161)'), { target: { value: 'https://tsa.example/tsr' } });
    fireEvent.click(screen.getByText('Guardar cambios'));
    await waitFor(() => expect(put).toHaveBeenCalledWith('/api/superadmin/tsa', { tsas: [{ url: 'https://tsa.example/tsr', auth: 'none' }], version: 0 }));
  });
});
