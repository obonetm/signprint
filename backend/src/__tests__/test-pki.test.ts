import https from 'https';
import { AddressInfo } from 'net';
import { TLSSocket } from 'tls';
import { loadTestPki, TestPkiEntityName, TestTlsOptions } from './test-pki';

/** T-00.3 · El helper de Node carga la PKI de prueba compartida (tests/pki/) y sirve para TLS y mTLS. */
describe('PKI de prueba compartida (helper de Node)', () => {
  const pki = loadTestPki();
  const leaves: TestPkiEntityName[] = ['department-seal', 'department-seal-revoked', 'tls-server', 'tsa', 'ocsp-responder', 'agent-client'];

  it('carga todas las entidades del manifiesto, marcadas como de prueba', () => {
    expect(pki.names().sort()).toEqual([
      'agent-client', 'agents-ca', 'department-seal', 'department-seal-revoked', 'intermediate-ca',
      'ocsp-responder', 'root-ca', 'tls-server', 'tsa',
    ]);
    expect(pki.manifest.notice).toMatch(/SIN VALIDEZ LEGAL/);
    for (const name of pki.names()) {
      const cert = pki.certificate(name);
      const meta = pki.entity(name);
      expect(cert.subject).toContain('O=ClinicSign PRUEBAS - SIN VALIDEZ LEGAL');
      expect(cert.serialNumber.replace(/^0+/, '').toLowerCase()).toBe(meta.serialHex);
      expect(cert.ca).toBe(meta.isCa);
      expect(new Date(cert.validFrom).getTime()).toBeLessThanOrEqual(Date.now());
      expect(new Date(cert.validTo).getTime()).toBeGreaterThan(Date.now());
    }
  });

  it('cada certificado lo firma su emisor y la cadena termina en la raíz autofirmada', () => {
    const root = pki.certificate('root-ca');
    expect(root.verify(root.publicKey)).toBe(true);
    for (const name of pki.names()) {
      const issuer = pki.entity(name).issuer;
      if (issuer === null) continue;
      const cert = pki.certificate(name);
      const issuerCert = pki.certificate(issuer);
      expect(cert.checkIssued(issuerCert)).toBe(true);
      expect(cert.verify(issuerCert.publicKey)).toBe(true);
      const chain = pki.chain(name);
      expect(chain[chain.length - 1].fingerprint256).toBe(root.fingerprint256);
    }
  });

  it('cada clave privada corresponde a su certificado', () => {
    for (const name of pki.names()) {
      expect(pki.certificate(name).checkPrivateKey(pki.privateKey(name))).toBe(true);
    }
  });

  it('las cadenas PEM llevan el certificado y sus intermedias, sin la raíz', () => {
    for (const name of leaves) {
      const pems: string[] = pki.chainPem(name).match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
      expect(pems).toHaveLength(pki.chain(name).length - 1);
      expect(pems[0]?.trim()).toBe(pki.certificatePem(name).trim());
    }
  });

  it('el certificado TLS cubre localhost y 127.0.0.1, y el revocado figura en el manifiesto', () => {
    const tls = pki.certificate('tls-server');
    expect(tls.checkHost('localhost')).toBe('localhost');
    expect(tls.checkHost('engine.clinicsign.test')).toBe('*.clinicsign.test');   // checkHost devuelve el SAN que casa
    expect(tls.checkHost('clinicsign.example')).toBeUndefined();
    expect(tls.checkIP('127.0.0.1')).toBe('127.0.0.1');
    expect(pki.entity('department-seal-revoked').revocation?.reason).toBe('keyCompromise');
    expect(pki.entity('department-seal').revocation).toBeNull();
  });

  describe('TLS con la PKI', () => {
    function listen(options: https.ServerOptions): Promise<https.Server> {
      const server = https.createServer(options, (req, res) => {
        const peer = (req.socket as TLSSocket).getPeerCertificate();
        res.end(JSON.stringify({ cn: peer && 'subject' in peer ? peer.subject?.CN ?? null : null }));
      });
      return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
    }
    function get(server: https.Server, opts: Partial<TestTlsOptions> & { servername?: string }): Promise<string> {
      const { port } = server.address() as AddressInfo;
      return new Promise((resolve, reject) => {
        const req = https.request(
          { host: '127.0.0.1', port, path: '/', agent: false, servername: opts.servername ?? 'localhost', ...opts },
          (res) => {
            let body = '';
            res.on('data', (chunk) => (body += chunk));
            res.on('end', () => resolve(body));
          },
        );
        req.on('error', reject);
        req.end();
      });
    }
    const close = (server: https.Server) => new Promise((resolve) => server.close(resolve));

    it('un cliente que confía en la raíz de prueba acepta el servidor; uno que no, lo rechaza', async () => {
      const server = await listen(pki.tlsServerOptions());
      try {
        await expect(get(server, { ca: pki.trustRootsPem() })).resolves.toContain('"cn":null');
        await expect(get(server, {})).rejects.toThrow(/certificate|self.signed|issuer/i);
      } finally {
        await close(server);
      }
    });

    it('mTLS: el servidor acepta al agente de la CA de agentes y rechaza un certificado sin clientAuth', async () => {
      const server = await listen({ ...pki.tlsServerOptions(), requestCert: true, rejectUnauthorized: true });
      try {
        const agent = pki.tlsClientOptions('agent-client');
        await expect(get(server, agent)).resolves.toBe(JSON.stringify({ cn: 'Agente PC-PRUEBAS-01' }));
        // Con rejectUnauthorized el servidor de Node corta la conexión sin alerta TLS: el cliente solo ve
        // ECONNRESET y el motivo queda en authorizationError del socket del servidor (tlsClientError)
        const rejected = new Promise<string | Error | undefined>((resolve) => {
          server.once('tlsClientError', (_err: Error, socket: TLSSocket) => resolve(socket.authorizationError));
        });
        const seal = pki.tlsClientOptions('department-seal');
        await expect(get(server, seal)).rejects.toMatchObject({ code: 'ECONNRESET' });
        // X509_V_ERR_INVALID_PURPOSE: el sello (EKU documentSigning) no vale para autenticar clientes TLS
        await expect(rejected).resolves.toBe('INVALID_PURPOSE');
      } finally {
        await close(server);
      }
    });
  });
});
