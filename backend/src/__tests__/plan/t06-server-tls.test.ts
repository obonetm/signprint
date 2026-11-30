import '../test-db';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { X509Certificate } from 'crypto';
import { removeTestDb } from '../test-db';
import { prisma } from '../helpers';
import { collectHealth } from '../../services/health.service';
import { checkServerCertificates, describeCertificateFile } from '../../services/server-certificates.service';

/**
 * PD-06: certificado TLS del servidor como Docker secret, su estado en /api/health/details (T-06.1), endurecimiento TLS
 * del proxy (T-06.3) y avisos de caducidad a 30 y 7 días (T-06.5). Certificados de tests/pki (solo tests).
 */

const ROOT = path.resolve(__dirname, '../../../..');
const PKI = path.join(ROOT, 'tests', 'pki', 'generated');
const SERVER_CHAIN = path.join(PKI, 'chains', 'tls-server.pem');   // servidor + intermedia: no autofirmado
const ROOT_CA = path.join(PKI, 'certs', 'root-ca.pem');            // autofirmado
const DAY = 24 * 60 * 60 * 1000;
const notAfterOf = (file: string) => new Date(new X509Certificate(fs.readFileSync(file, 'utf8')).validTo);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinicsign-tls-'));
const previous = { tls: process.env.TLS_CERT_FILE, ca: process.env.AGENT_CA_CERT_FILE };
afterAll(async () => {
  for (const [k, v] of [['TLS_CERT_FILE', previous.tls], ['AGENT_CA_CERT_FILE', previous.ca]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  await prisma.$disconnect();
  removeTestDb();
});

describe('T-06.1 · estado del certificado TLS', () => {
  it('describe el certificado del servidor (el primero de la cadena) con sus días restantes y niveles a 30 y 7 días', () => {
    const notAfter = notAfterOf(SERVER_CHAIN);
    const at = (daysBefore: number) => describeCertificateFile(SERVER_CHAIN, new Date(notAfter.getTime() - daysBefore * DAY));

    const ok = at(100);
    expect(ok).toMatchObject({ configured: true, unreadable: false, selfSigned: false, level: 'ok' });
    expect(ok.daysRemaining).toBeGreaterThanOrEqual(99);
    expect(ok.subject).not.toContain('\n');
    expect(at(20).level).toBe('warning');
    expect(at(5).level).toBe('critical');
    expect(describeCertificateFile(SERVER_CHAIN, new Date(notAfter.getTime() + DAY)).level).toBe('expired');
  });

  it('detecta un certificado autofirmado', () => {
    expect(describeCertificateFile(ROOT_CA).selfSigned).toBe(true);
  });

  it('sin archivo no está configurado; un archivo que no es PEM se marca ilegible (crítico)', () => {
    expect(describeCertificateFile(undefined).configured).toBe(false);
    expect(describeCertificateFile(path.join(dir, 'no-existe.pem')).configured).toBe(false);
    const junk = path.join(dir, 'basura.pem');
    fs.writeFileSync(junk, 'esto no es un certificado');
    expect(describeCertificateFile(junk)).toMatchObject({ configured: true, unreadable: true, level: 'critical' });
  });

  it('/api/health/details incluye el estado del TLS y un TLS autofirmado degrada el servicio', async () => {
    process.env.TLS_CERT_FILE = ROOT_CA;
    const report = await collectHealth();
    expect(report.details.serverCertificates.tls).toMatchObject({ configured: true, selfSigned: true });
    expect(report.status).toBe('degraded');
    delete process.env.TLS_CERT_FILE;
  });
});

describe('T-06.5 · avisos de caducidad de los certificados del servidor', () => {
  it('avisa del TLS y de la CA de agentes por debajo de 30 días y de forma crítica a 7 o menos', () => {
    process.env.TLS_CERT_FILE = SERVER_CHAIN;
    process.env.AGENT_CA_CERT_FILE = SERVER_CHAIN;
    const notAfter = notAfterOf(SERVER_CHAIN);

    expect(checkServerCertificates(new Date(notAfter.getTime() - 100 * DAY))).toEqual([]);
    expect(checkServerCertificates(new Date(notAfter.getTime() - 20 * DAY)).map(w => [w.certificate, w.level]))
      .toEqual([['tls', 'warning'], ['agentCa', 'warning']]);
    expect(checkServerCertificates(new Date(notAfter.getTime() - 3 * DAY)).every(w => w.level === 'critical')).toBe(true);
    expect(checkServerCertificates(new Date(notAfter.getTime() + DAY)).every(w => w.level === 'expired')).toBe(true);
    delete process.env.TLS_CERT_FILE;
    delete process.env.AGENT_CA_CERT_FILE;
  });
});

describe('T-06.1 / T-06.3 · configuración TLS del proxy', () => {
  const conf = fs.readFileSync(path.join(ROOT, 'nginx-proxy.conf'), 'utf8').replace(/#.*$/gm, '');
  const directive = (name: string) => conf.match(new RegExp(`^\\s*${name}\\s+([^;]+);`, 'm'))?.[1].trim();

  it('el certificado y la clave salen de los Docker secrets tls_cert y tls_key', () => {
    expect(directive('ssl_certificate')).toBe('/run/secrets/tls_cert');
    expect(directive('ssl_certificate_key')).toBe('/run/secrets/tls_key');
    expect(conf).not.toContain('/etc/nginx/certs/cert.pem');
  });

  it('solo TLS 1.2 y 1.3, y en 1.2 solo ECDHE con AEAD (sin CBC, RSA estático, 3DES, RC4 ni MD5)', () => {
    expect(directive('ssl_protocols')).toBe('TLSv1.2 TLSv1.3');
    const suites = directive('ssl_ciphers')!.split(':');
    expect(suites.length).toBeGreaterThan(0);
    for (const s of suites) {
      expect(s).toMatch(/^ECDHE-(ECDSA|RSA)-/);
      expect(s).toMatch(/GCM|CHACHA20-POLY1305/);
      expect(s).not.toMatch(/CBC|SHA1$|3DES|RC4|MD5|NULL|EXPORT/);
    }
    expect(directive('ssl_prefer_server_ciphers')).toBe('off');
    expect(directive('ssl_session_tickets')).toBe('off');
  });

  it('HSTS de un año sin preload (dominio interno) y OCSP stapling activado', () => {
    expect(conf).toMatch(/add_header Strict-Transport-Security "max-age=31536000" always;/);
    expect(conf).not.toMatch(/preload/);
    expect(directive('ssl_stapling')).toBe('on');
    expect(directive('ssl_stapling_verify')).toBe('on');
    expect(directive('ssl_trusted_certificate')).toBe('/run/secrets/tls_cert');
  });

  it('setup-install.sh solo genera un autofirmado con --dev-selfsigned', () => {
    const setup = fs.readFileSync(path.join(ROOT, 'setup-install.sh'), 'utf8');
    expect(setup).toContain('--dev-selfsigned) DEV_SELFSIGNED="true"');
    expect(setup).toMatch(/ensure_tls_cert "\$SECRETS_DIR" "\$SSL_CERTS_PATH" "\$DEV_SELFSIGNED"/);
    expect(setup).not.toMatch(/openssl req -x509/);   // la generación está en scripts/tls-cert.sh, tras la comprobación
    const tls = fs.readFileSync(path.join(ROOT, 'scripts', 'tls-cert.sh'), 'utf8');
    expect(tls).toMatch(/elif \[ "\$dev" = "true" \]; then[\s\S]*openssl req -x509/);
    expect(tls).toContain('NO APTO PARA PRODUCCIÓN');
  });
});
