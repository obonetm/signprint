import api from './api';

/**
 * SEC-7: «Solicitar PIN al ver o eliminar documentos firmados» es un ajuste del departamento que valida el
 * servidor (403 PIN_REQUIRED si la sesión no acaba de introducir el PIN). La tablet lo lee para pedir el PIN
 * antes de la acción; si aun así el servidor lo exige, lo pide al recibir la respuesta.
 */
export const REQUIRE_PIN_SIGNED_DOCS_SETTING = 'require_pin_signed_docs';

export interface RequirePinSetting { enabled: boolean; version?: number }

export async function loadRequirePinSetting(): Promise<RequirePinSetting> {
  const { data } = await api.get<Record<string, { value: string; version: number }>>('/api/settings');
  const entry = data?.[REQUIRE_PIN_SIGNED_DOCS_SETTING];
  return { enabled: entry?.value === 'true', version: entry?.version };
}

/** ¿El servidor ha rechazado la petición porque falta el PIN? Lee también respuestas pedidas como blob. */
export async function isPinRequiredError(error: unknown): Promise<boolean> {
  const response = (error as { response?: { status?: number; data?: unknown } } | null)?.response;
  if (response?.status !== 403) return false;
  let body = response.data;
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    try { body = JSON.parse(await body.text()); } catch { return false; }
  }
  return (body as { code?: unknown } | null)?.code === 'PIN_REQUIRED';
}
