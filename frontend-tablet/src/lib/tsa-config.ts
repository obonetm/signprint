/**
 * ADR-0017: tipos y reglas de la pantalla «Sello de tiempo» de SuperAdmin (GET/PUT /api/superadmin/tsa).
 * El servidor valida igual; aquí se comprueba antes de enviar para dar el aviso junto al campo.
 */

export const TSA_AUTH_TYPES = ['none', 'basic', 'header', 'client_cert'] as const;
export type TsaAuthType = typeof TSA_AUTH_TYPES[number];
export const MAX_TSAS = 5;

export const AUTH_LABEL: Record<TsaAuthType, string> = {
  none: 'Sin autenticación',
  basic: 'Usuario y contraseña',
  header: 'Cabecera con token',
  client_cert: 'Certificado de cliente (.p12)',
};

/** TSA guardada, tal como la devuelve el servidor (sin secretos). */
export interface TsaView {
  id: string;
  url: string;
  auth: TsaAuthType;
  username: string | null;
  headerName: string | null;
  passwordSet: boolean;
  headerValueSet: boolean;
  clientCertSet: boolean;
}

export interface TrustRootView { sha256: string; subject: string; notAfter: string }

export interface TsaConfigView {
  tsas: TsaView[];
  roots: TrustRootView[];
  version: number;
  updatedAt: string | null;
}

/** Fila editable. Los secretos vacíos significan «conservar el guardado» (si lo hay). */
export interface TsaDraft {
  key: string;
  id?: string;
  url: string;
  auth: TsaAuthType;
  username: string;
  password: string;
  headerName: string;
  headerValue: string;
  clientCertP12: string;
  clientCertFileName: string;
  clientCertPassword: string;
  saved?: Pick<TsaView, 'auth' | 'passwordSet' | 'headerValueSet' | 'clientCertSet'>;
}

let counter = 0;
const nextKey = () => `tsa-${++counter}`;

export function emptyDraft(): TsaDraft {
  return {
    key: nextKey(), url: 'https://', auth: 'none', username: '', password: '', headerName: '', headerValue: '',
    clientCertP12: '', clientCertFileName: '', clientCertPassword: '',
  };
}

export function draftFromView(view: TsaView): TsaDraft {
  return {
    ...emptyDraft(), id: view.id, url: view.url, auth: view.auth, username: view.username ?? '',
    headerName: view.headerName ?? '',
    saved: { auth: view.auth, passwordSet: view.passwordSet, headerValueSet: view.headerValueSet, clientCertSet: view.clientCertSet },
  };
}

/** ¿El secreto ya está guardado para este tipo de autenticación (se puede dejar en blanco)? */
export function secretKept(draft: TsaDraft, field: 'password' | 'headerValue' | 'clientCert'): boolean {
  if (!draft.saved || draft.saved.auth !== draft.auth) return false;
  if (field === 'password') return draft.saved.passwordSet;
  if (field === 'headerValue') return draft.saved.headerValueSet;
  return draft.saved.clientCertSet;
}

const RESERVED_HEADERS = new Set(['host', 'content-type', 'content-length', 'transfer-encoding', 'connection', 'user-agent']);

/** Primer problema de la fila, o null si se puede guardar o probar. */
export function draftProblem(draft: TsaDraft): string | null {
  const url = draft.url.trim();
  if (!/^https:\/\/[^\s]+\.[^\s]+/i.test(url) && !/^https:\/\/[^\s/]+:\d+/.test(url)) return 'La URL debe empezar por https:// y ser completa.';
  if (draft.auth === 'basic') {
    if (!draft.username.trim()) return 'Falta el usuario.';
    if (draft.username.includes(':')) return 'El usuario no puede contener «:».';
    if (!draft.password && !secretKept(draft, 'password')) return 'Falta la contraseña.';
  }
  if (draft.auth === 'header') {
    const name = draft.headerName.trim();
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/.test(name) || RESERVED_HEADERS.has(name.toLowerCase())) return 'El nombre de la cabecera no es válido (por ejemplo, Authorization o X-Api-Key).';
    if (!draft.headerValue && !secretKept(draft, 'headerValue')) return 'Falta el valor de la cabecera.';
    if (/[\r\n]/.test(draft.headerValue)) return 'El valor de la cabecera no puede tener saltos de línea.';
  }
  if (draft.auth === 'client_cert' && !draft.clientCertP12 && !secretKept(draft, 'clientCert')) return 'Falta el certificado de cliente (.p12).';
  return null;
}

/** Cuerpo de la TSA para PUT /api/superadmin/tsa y POST /api/superadmin/tsa/test (solo los campos de su tipo). */
export function draftToInput(draft: TsaDraft): Record<string, unknown> {
  const input: Record<string, unknown> = { url: draft.url.trim(), auth: draft.auth };
  if (draft.id) input.id = draft.id;
  if (draft.auth === 'basic') {
    input.username = draft.username.trim();
    if (draft.password) input.password = draft.password;
  }
  if (draft.auth === 'header') {
    input.headerName = draft.headerName.trim();
    if (draft.headerValue) input.headerValue = draft.headerValue;
  }
  if (draft.auth === 'client_cert') {
    if (draft.clientCertP12) input.clientCertP12 = draft.clientCertP12;
    if (draft.clientCertPassword) input.clientCertPassword = draft.clientCertPassword;
  }
  return input;
}

/** Mueve la fila `index` una posición (−1 arriba, +1 abajo). */
export function moveDraft<T>(list: T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta;
  if (target < 0 || target >= list.length) return list;
  const next = [...list];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/** Contenido de un archivo en Base64 (para el .p12 de cliente). */
export async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Resultado de «Probar conexión» (lo que devuelve el servidor). */
export interface TsaTestResult {
  ok: boolean;
  url: string;
  error?: string;
  genTime?: string;
  trusted?: boolean;
  reason?: string;
  tsaCertificate?: { subject?: string; issuer?: string; notAfter?: string; sha256?: string };
  chain?: { subject?: string; sha256?: string; notAfter?: string }[];
  root?: { subject?: string; sha256?: string; notAfter?: string; pem?: string };
  rootConfirmed?: boolean;
}

/** Huella SHA-256 en grupos de 4 caracteres, para cotejarla a ojo con la que publica el prestador. */
export function formatFingerprint(sha256: string | undefined): string {
  return (sha256 ?? '').toUpperCase().match(/.{1,4}/g)?.join(' ') ?? '';
}
