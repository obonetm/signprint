import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../lib/speech', () => ({ isSpeechSupported: () => true, speak: vi.fn(() => () => {}) }));

import { speak } from '../lib/speech';
import { useReadAloud } from '../features/signatures/hooks/useReadAloud';
import { SIGNER_LANGS, signerTexts } from '../features/signatures/i18n';

/** AUDITORIA CFG-8: el firmante que elige catalán o inglés lee y oye su idioma (antes, la voz siempre en es-ES). */
describe('idioma del firmante', () => {
  it.each(SIGNER_LANGS)('la lectura en voz alta usa la voz de %s', async (lang) => {
    const tx = signerTexts(lang);
    const { result } = renderHook(() => useReadAloud({
      currentPage: 1, modeKind: 'signer', pageText: async () => 'Texto de la página', onRead: () => {},
      speechLang: tx.speechLang, noReadableText: tx.noReadableText,
    }));
    await act(() => result.current.toggleSpeech());
    expect(speak).toHaveBeenLastCalledWith('Texto de la página', expect.any(Function), tx.speechLang);
  });

  it('sin texto legible, el aviso sale en el idioma del firmante', async () => {
    const tx = signerTexts('ca');
    const { result } = renderHook(() => useReadAloud({
      currentPage: 1, modeKind: 'signer', pageText: async () => '  ', onRead: () => {},
      speechLang: tx.speechLang, noReadableText: tx.noReadableText,
    }));
    await act(() => result.current.toggleSpeech());
    expect(result.current.speechInfo).toBe(tx.noReadableText);
  });

  it('las voces son distintas por idioma y los textos nuevos existen en los tres', () => {
    expect(new Set(SIGNER_LANGS.map(l => signerTexts(l).speechLang)).size).toBe(SIGNER_LANGS.length);
    for (const l of SIGNER_LANGS) {
      const tx = signerTexts(l);
      expect(tx.signatureSaved(tx.roles.PATIENT)).toContain(tx.roles.PATIENT.toLowerCase());
      expect(tx.pageOf(2, 5)).toMatch(/2.*5/);
    }
  });
});
