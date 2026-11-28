import { describe, expect, it } from 'vitest';
import { isPinRequiredError } from '../lib/signed-docs-pin';

/** SEC-7: la tablet reconoce el 403 PIN_REQUIRED del servidor, también en las descargas pedidas como blob. */
describe('isPinRequiredError', () => {
  const err = (status: number, data: unknown) => ({ response: { status, data } });

  it('reconoce el código en JSON y en un blob', async () => {
    expect(await isPinRequiredError(err(403, { code: 'PIN_REQUIRED' }))).toBe(true);
    const blob = new Blob([JSON.stringify({ error: 'Introduzca su PIN', code: 'PIN_REQUIRED' })], { type: 'application/json' });
    expect(await isPinRequiredError(err(403, blob))).toBe(true);
  });

  it('no confunde otros 403 ni otros errores', async () => {
    expect(await isPinRequiredError(err(403, { code: 'MUST_CHANGE_SECRET' }))).toBe(false);
    expect(await isPinRequiredError(err(401, { code: 'PIN_REQUIRED' }))).toBe(false);
    expect(await isPinRequiredError(err(403, new Blob(['no es json'])))).toBe(false);
    expect(await isPinRequiredError(new Error('sin red'))).toBe(false);
    expect(await isPinRequiredError(null)).toBe(false);
  });
});
