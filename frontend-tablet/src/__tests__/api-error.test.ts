import { AxiosError, AxiosHeaders } from 'axios';
import { describe, expect, it } from 'vitest';
import { apiErrorMessage } from '../lib/api-error';
import { DOCUMENT_STATUS, isActiveStatus } from '../types';

const axiosError = (status: number, data: unknown) =>
  new AxiosError('fallo', 'ERR_BAD_RESPONSE', undefined, undefined, {
    status, statusText: '', data, headers: {}, config: { headers: new AxiosHeaders() },
  });

describe('apiErrorMessage (Q2)', () => {
  it('usa el texto que el servidor escribió para el usuario', () => {
    expect(apiErrorMessage(axiosError(409, { error: 'El documento ya está bloqueado.' }), 'x')).toBe('El documento ya está bloqueado.');
  });

  it('cae al texto por defecto sin `error` en la respuesta, con errores de red o con cualquier otro valor', () => {
    expect(apiErrorMessage(axiosError(500, '<html>'), 'Error al guardar')).toBe('Error al guardar');
    expect(apiErrorMessage(new Error('Network Error'), 'Sin conexión')).toBe('Sin conexión');
    expect(apiErrorMessage(undefined, 'Por defecto')).toBe('Por defecto');
  });
});

describe('estados de documento (espejo del backend)', () => {
  it('solo PENDING y PROCESSING siguen en la bandeja', () => {
    expect(Object.values(DOCUMENT_STATUS).filter(isActiveStatus)).toEqual(['PENDING', 'PROCESSING']);
  });
});
