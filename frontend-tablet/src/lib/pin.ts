/**
 * Regla del PIN de los profesionales (L3). Copia de la regla del servidor (`backend/src/constants.ts`,
 * PIN_MIN_LENGTH / PIN_MAX_LENGTH), que es la que manda: si se cambia allí, cambiarla también aquí.
 */
export const PIN_MIN_LENGTH = 4;
export const PIN_MAX_LENGTH = 8;
export const PIN_RULE_MESSAGE = `El PIN debe tener entre ${PIN_MIN_LENGTH} y ${PIN_MAX_LENGTH} dígitos numéricos.`;
const PIN_PATTERN = new RegExp(`^\\d{${PIN_MIN_LENGTH},${PIN_MAX_LENGTH}}$`);

export const isValidPin = (pin: string): boolean => PIN_PATTERN.test(pin);
