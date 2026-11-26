import axios from 'axios';

/**
 * Mensaje que el servidor escribió para el usuario (`{ error }` de la API) o, si no lo hay, el texto por
 * defecto (Q2: sustituye a `catch (err: any)` + `err.response?.data?.error`).
 */
export function apiErrorMessage(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) {
    const message = (error.response?.data as { error?: unknown } | undefined)?.error;
    if (typeof message === 'string' && message) return message;
  }
  return fallback;
}
