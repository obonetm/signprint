import { describe, expect, it } from 'vitest';
import { noticeFromSettings, PRIVACY_NOTICE_SETTING } from '../features/signatures/hooks/usePrivacyNotice';
import { PRIVACY_NOTICE_DRAFT } from '../components/admin/PrivacyNoticeSettings';

describe('texto informativo antes de firmar (F7)', () => {
  it('lee el texto del ajuste del departamento tal cual (su hash debe coincidir con el del servidor)', () => {
    const text = '  Responsable: Hospital.\nMás información: ...  ';
    expect(noticeFromSettings({ [PRIVACY_NOTICE_SETTING]: { value: text, version: 2 } })).toBe(text);
  });

  it('sin ajuste, vacío o con forma inesperada no muestra nada', () => {
    expect(noticeFromSettings({})).toBeNull();
    expect(noticeFromSettings({ [PRIVACY_NOTICE_SETTING]: { value: '   ' } })).toBeNull();
    expect(noticeFromSettings({ [PRIVACY_NOTICE_SETTING]: { value: 3 } })).toBeNull();
    expect(noticeFromSettings(null)).toBeNull();
  });

  it('el texto de partida obliga a completar los datos del responsable', () => {
    expect(PRIVACY_NOTICE_DRAFT).toMatch(/\[hospital\]/);
    expect(PRIVACY_NOTICE_DRAFT.length).toBeLessThanOrEqual(2000);
  });
});
