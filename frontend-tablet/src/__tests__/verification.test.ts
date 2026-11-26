import { describe, expect, it, vi } from 'vitest';
import { csvFromLocation, fileSha256, friendlyName, lookupCsv, normalizeCsv } from '../lib/verification';

/** A6: espejo de la normalización del servidor y consulta /api/verify. */
describe('normalizeCsv', () => {
  it('acepta minúsculas, espacios y la confusión O/0, I/L/1', () => {
    expect(normalizeCsv('7k3m 9qx2 h4rt 0vwz')).toBe('7K3M-9QX2-H4RT-0VWZ');
    expect(normalizeCsv('7K3M-9QX2-H4RT-OVWZ')).toBe('7K3M-9QX2-H4RT-0VWZ');
    expect(normalizeCsv('7K3M9QX2H4RTIVWL')).toBe('7K3M-9QX2-H4RT-1VW1');
  });

  it('rechaza lo que no puede ser un CSV', () => {
    for (const bad of ['', '7K3M-9QX2', '7K3M-9QX2-H4RT-0VWU', 'x'.repeat(80)]) expect(normalizeCsv(bad)).toBeNull();
  });
});

describe('friendlyName', () => {
  it('resume el titular del certificado', () => {
    expect(friendlyName('Common Name: Sello Cirugía, Organization: Hospital de Prueba, Country: ES')).toBe('Sello Cirugía — Hospital de Prueba');
    expect(friendlyName('Common Name: CA Raíz, Country: ES')).toBe('CA Raíz');
    expect(friendlyName('algo raro')).toBe('algo raro');
  });
});

describe('csvFromLocation', () => {
  it('lee el parámetro del QR', () => {
    expect(csvFromLocation('?csv=7K3M-9QX2-H4RT-0VWZ')).toBe('7K3M-9QX2-H4RT-0VWZ');
    expect(csvFromLocation('')).toBe('');
  });
});

describe('lookupCsv', () => {
  const respond = (status: number, body: unknown) => vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));

  it('devuelve el resultado y consulta la ruta pública sin cabeceras de sesión', async () => {
    const fetchMock = respond(200, { csv: 'X', status: 'VALID' });
    const out = await lookupCsv('7K3M-9QX2-H4RT-0VWZ', fetchMock);
    expect(out).toEqual({ kind: 'found', result: { csv: 'X', status: 'VALID' } });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/verify/7K3M-9QX2-H4RT-0VWZ');
    expect(Object.keys(init.headers)).toEqual(['Accept']);
  });

  it.each([[404, 'not-found'], [400, 'invalid'], [429, 'rate-limited'], [500, 'error']])('HTTP %i → %s con el mensaje del servidor', async (status, kind) => {
    const out = await lookupCsv('7K3M-9QX2-H4RT-0VWZ', respond(status, { error: 'mensaje' }));
    expect(out).toEqual({ kind, message: 'mensaje' });
  });

  it('sin conexión informa sin lanzar', async () => {
    const out = await lookupCsv('7K3M-9QX2-H4RT-0VWZ', vi.fn().mockRejectedValue(new TypeError('offline')));
    expect(out.kind).toBe('error');
  });
});

describe('fileSha256', () => {
  it('calcula la huella del archivo en el navegador', async () => {
    // SHA-256("abc")
    expect(await fileSha256(new Blob(['abc']))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
