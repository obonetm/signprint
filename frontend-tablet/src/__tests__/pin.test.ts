import { describe, expect, it } from 'vitest';
import { isValidPin, PIN_MAX_LENGTH, PIN_MIN_LENGTH, PIN_RULE_MESSAGE } from '../lib/pin';

describe('regla del PIN (L3)', () => {
  it('coincide con la del servidor (4–8 dígitos)', () => {
    expect(PIN_MIN_LENGTH).toBe(4);
    expect(PIN_MAX_LENGTH).toBe(8);
    expect(PIN_RULE_MESSAGE).toContain('4');
    expect(PIN_RULE_MESSAGE).toContain('8');
  });

  it.each(['1234', '123456', '12345678'])('acepta %s', pin => {
    expect(isValidPin(pin)).toBe(true);
  });

  it.each(['', '123', '123456789', '12a4', ' 1234', '1234 ', '12.4', '١٢٣٤'])('rechaza %j', pin => {
    expect(isValidPin(pin)).toBe(false);
  });
});
