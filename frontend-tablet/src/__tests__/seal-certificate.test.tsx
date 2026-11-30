import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import api from '../lib/api';
import { sealCertificateNeedsAttention, sealCertificateText, type SealCertificateStatus } from '../lib/seal-certificate';
import { SuperAdminSealCertificateView } from '../components/superadmin/SuperAdminSealCertificateView';

/** ADR-0018: certificado de sello único del hospital, gestionado por SuperAdmin y visible para IT. */
const none: SealCertificateStatus = {
  configured: false, subject: null, issuer: null, notAfter: null, daysRemaining: null, expiringSoon: false, expired: false, uploadedAt: null,
};
const ok: SealCertificateStatus = {
  configured: true, subject: 'CN=Hospital Ejemplo', issuer: 'CN=CA Ejemplo', notAfter: '2027-06-01T00:00:00.000Z', daysRemaining: 180,
  expiringSoon: false, expired: false, uploadedAt: '2026-11-30T10:00:00.000Z',
};

describe('ADR-0018 · texto del estado del certificado', () => {
  it('explica cada caso y solo avisa si caduca o caducó', () => {
    expect(sealCertificateText(none)).toMatch(/No hay certificado de sello del hospital.*motor/);
    expect(sealCertificateText(ok)).toBe('Titular: CN=Hospital Ejemplo. Caduca el 2027-06-01 (quedan 180 días).');
    expect(sealCertificateText({ ...ok, daysRemaining: 10, expiringSoon: true })).toMatch(/renovarlo cuanto antes/);
    expect(sealCertificateText({ ...ok, expired: true })).toMatch(/CADUCÓ el 2027-06-01.*SuperAdmin/);
    expect(sealCertificateText({ ...ok, notAfter: null })).toMatch(/Caducidad desconocida/);
    expect(sealCertificateNeedsAttention(ok)).toBe(false);
    expect(sealCertificateNeedsAttention({ ...ok, expiringSoon: true })).toBe(true);
    expect(sealCertificateNeedsAttention(none)).toBe(false);
  });
});

describe('SuperAdminSealCertificateView', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('sin certificado lo avisa y sube el archivo con su contraseña', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: none });
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { certificate: ok } });
    render(<SuperAdminSealCertificateView />);
    expect((await screen.findByTestId('seal-certificate-status')).textContent).toMatch(/No hay certificado/);

    const button = screen.getByText('Validar y guardar').closest('button')!;
    expect(button.disabled).toBe(true);
    const file = new File([new Uint8Array([0x30, 0x82])], 'hospital.p12', { type: 'application/x-pkcs12' });
    fireEvent.change(screen.getByLabelText('Archivo (.p12 o .pfx)'), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText('Contraseña del certificado'), { target: { value: 'secreta' } });
    fireEvent.click(button);

    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/superadmin/seal-certificate', expect.any(FormData), expect.anything()));
    const form = post.mock.calls[0][1] as FormData;
    expect(form.get('password')).toBe('secreta');
    expect((form.get('certificate') as File).name).toBe('hospital.p12');
    expect(await screen.findByText(/Titular: CN=Hospital Ejemplo/)).toBeTruthy();
    expect(screen.getByText('Emisor: CN=CA Ejemplo')).toBeTruthy();
    expect(screen.getByText('Sustituir el certificado')).toBeTruthy();
  });
});
