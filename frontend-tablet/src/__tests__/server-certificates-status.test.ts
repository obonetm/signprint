import { describe, expect, it } from 'vitest';
import { parseServerCertificates, serverCertificatesWarning } from '../lib/server-certificates-status';

/** T-06.5: avisos del panel de IT sobre los certificados del servidor. */
const cert = (over: Record<string, unknown> = {}) => ({
  configured: true, unreadable: false, selfSigned: false, notAfter: '2027-01-15T00:00:00.000Z', daysRemaining: 100, level: 'ok', ...over,
});
const body = (tls: unknown, agentCa: unknown = cert()) => ({ serverCertificates: { tls, agentCa } });

describe('T-06.5 · avisos de certificados del servidor', () => {
  it('sin datos o sin nada que avisar no muestra nada', () => {
    expect(serverCertificatesWarning(parseServerCertificates({}))).toBeNull();
    expect(serverCertificatesWarning(parseServerCertificates(body(cert())))).toBeNull();
    expect(serverCertificatesWarning(parseServerCertificates(body({ configured: false }, { configured: false })))).toBeNull();
  });

  it('a menos de 30 días avisa en ámbar con los días y la fecha', () => {
    const w = serverCertificatesWarning(parseServerCertificates(body(cert({ level: 'warning', daysRemaining: 20 }))));
    expect(w?.severity).toBe('warning');
    expect(w?.messages).toEqual(['El certificado TLS del servidor caduca en 20 días (2027-01-15): prepare la renovación.']);
  });

  it('a 7 días o menos, caducado, ilegible o TLS autofirmado es crítico (rojo)', () => {
    expect(serverCertificatesWarning(parseServerCertificates(body(cert({ level: 'critical', daysRemaining: 3 }))))?.severity).toBe('critical');
    expect(serverCertificatesWarning(parseServerCertificates(body(cert(), cert({ level: 'expired', daysRemaining: -2 }))))?.messages[0])
      .toContain('CA de agentes Windows caducó');
    expect(serverCertificatesWarning(parseServerCertificates(body(cert({ unreadable: true, level: 'critical' }))))?.messages[0]).toContain('no se puede leer');
    const selfSigned = serverCertificatesWarning(parseServerCertificates(body(cert({ selfSigned: true }))));
    expect(selfSigned?.severity).toBe('critical');
    expect(selfSigned?.messages[0]).toContain('AUTOFIRMADO');
  });

  it('un nivel desconocido se trata como ok (no inventa avisos)', () => {
    expect(serverCertificatesWarning(parseServerCertificates(body(cert({ level: 'raro' }))))).toBeNull();
  });
});
