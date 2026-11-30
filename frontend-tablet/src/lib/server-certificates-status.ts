/**
 * T-06.1 / T-06.5: certificados del propio servidor (TLS del proxy y CA de agentes Windows). El backend los informa en
 * GET /api/health/details (solo IT) como `serverCertificates`; el panel de IT avisa a 30 días, de forma crítica a 7 o
 * menos, si ya caducaron, si no se pueden leer y si el TLS es autofirmado.
 */
export type CertificateLevel = 'ok' | 'warning' | 'critical' | 'expired';

export interface ServerCertificate {
  configured: boolean;
  unreadable: boolean;
  selfSigned: boolean;
  notAfter: string | null;
  daysRemaining: number | null;
  level: CertificateLevel;
}

export interface ServerCertificatesStatus {
  tls: ServerCertificate | null;
  agentCa: ServerCertificate | null;
}

const LEVELS: readonly CertificateLevel[] = ['ok', 'warning', 'critical', 'expired'];

function parseOne(value: unknown): ServerCertificate | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const days = v.daysRemaining;
  return {
    configured: v.configured === true,
    unreadable: v.unreadable === true,
    selfSigned: v.selfSigned === true,
    notAfter: typeof v.notAfter === 'string' ? v.notAfter : null,
    daysRemaining: typeof days === 'number' && Number.isFinite(days) ? days : null,
    level: LEVELS.includes(v.level as CertificateLevel) ? (v.level as CertificateLevel) : 'ok',
  };
}

/** Lee `serverCertificates` de la respuesta de /api/health/details; null si no viene. */
export function parseServerCertificates(body: unknown): ServerCertificatesStatus | null {
  if (!body || typeof body !== 'object') return null;
  const certs = (body as { serverCertificates?: unknown }).serverCertificates;
  if (!certs || typeof certs !== 'object') return null;
  const c = certs as Record<string, unknown>;
  return { tls: parseOne(c.tls), agentCa: parseOne(c.agentCa) };
}

export interface ServerCertificateWarning {
  /** critical: rojo (caducado, ≤ 7 días, ilegible o TLS autofirmado); warning: ámbar (< 30 días) */
  severity: 'warning' | 'critical';
  messages: string[];
}

const NAMES = { tls: 'El certificado TLS del servidor', agentCa: 'El certificado de la CA de agentes Windows' } as const;

function describe(name: string, c: ServerCertificate): { severity: 'warning' | 'critical'; text: string } | null {
  if (!c.configured) return null;
  const date = c.notAfter ? c.notAfter.slice(0, 10) : '';
  if (c.unreadable) return { severity: 'critical', text: `${name} no se puede leer: revise el archivo en el servidor.` };
  if (c.level === 'expired') return { severity: 'critical', text: `${name} caducó el ${date}: sustitúyalo cuanto antes.` };
  if (c.level === 'critical') return { severity: 'critical', text: `${name} caduca en ${c.daysRemaining} día(s) (${date}): renuévelo ya.` };
  if (c.level === 'warning') return { severity: 'warning', text: `${name} caduca en ${c.daysRemaining} días (${date}): prepare la renovación.` };
  return null;
}

/** Avisos para IT, o null si no hay nada que avisar. */
export function serverCertificatesWarning(status: ServerCertificatesStatus | null): ServerCertificateWarning | null {
  if (!status) return null;
  const found: { severity: 'warning' | 'critical'; text: string }[] = [];
  if (status.tls?.configured && status.tls.selfSigned) {
    found.push({ severity: 'critical', text: 'El certificado TLS del servidor es AUTOFIRMADO: no es apto para producción. Use el de la CA del hospital.' });
  }
  for (const key of ['tls', 'agentCa'] as const) {
    const c = status[key];
    const d = c ? describe(NAMES[key], c) : null;
    if (d) found.push(d);
  }
  if (found.length === 0) return null;
  return { severity: found.some(f => f.severity === 'critical') ? 'critical' : 'warning', messages: found.map(f => f.text) };
}
