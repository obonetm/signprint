import crypto from 'crypto';
import * as x509 from '@peculiar/x509';
import { api, MINIMAL_PDF } from './helpers';

/**
 * Agentes Windows en los tests: se registran con un código de IT y una CSR (como `windows-agent.exe --enroll`) y suben
 * por mTLS. En producción nginx verifica el certificado y lo pasa en X-Client-Cert / X-Client-Verify
 * (nginx-proxy.conf); aquí se simulan esas cabeceras.
 */
export async function enrollAgent(itToken: string, tenantId: string, hostname: string): Promise<{ agentId: string; certificate: string }> {
  const alg = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
  const keys = await crypto.webcrypto.subtle.generateKey(alg, true, ['sign', 'verify']) as crypto.webcrypto.CryptoKeyPair;
  const csr = await x509.Pkcs10CertificateRequestGenerator.create({ name: 'CN=x', keys, signingAlgorithm: alg }, crypto.webcrypto as never);
  const codeRes = await api().post('/api/v1/agents/enrollment-codes').set('X-Tenant-Id', tenantId).set('Authorization', `Bearer ${itToken}`);
  if (codeRes.status !== 201) throw new Error(`No se pudo crear el código de registro (${codeRes.status}).`);
  const res = await api().post('/api/v1/agents/enroll').send({ code: codeRes.body.code, csr: csr.toString('pem'), hostname });
  if (res.status !== 201) throw new Error(`No se pudo registrar el agente (${res.status}).`);
  return { agentId: res.body.agentId, certificate: res.body.certificate };
}

/** Lo que haría nginx tras verificar el certificado del agente. */
export const viaNginx = (certPem: string, verify = 'SUCCESS'): Record<string, string> =>
  ({ 'X-Client-Verify': verify, 'X-Client-Cert': encodeURIComponent(certPem) });

export const idempotencyKeyOf = (pdf: Buffer): string => `sha256-${crypto.createHash('sha256').update(pdf).digest('hex')}`;

/** Subida del agente (POST /api/v1/agents/upload) con su certificado y la Idempotency-Key del PDF. */
export function agentUpload(certPem: string, opts: { pdf?: Buffer; filename?: string; originPc?: string; headers?: Record<string, string>; idempotencyKey?: string | null } = {}) {
  const pdf = opts.pdf ?? MINIMAL_PDF;
  const filename = opts.filename ?? 'a.pdf';
  const req = api().post('/api/v1/agents/upload').set(viaNginx(certPem)).set(opts.headers ?? {});
  const key = opts.idempotencyKey === undefined ? idempotencyKeyOf(pdf) : opts.idempotencyKey;
  if (key) req.set('Idempotency-Key', key);
  return req.field('filename', filename).field('originPc', opts.originPc ?? 'PC-X')
    .attach('pdf', pdf, { filename, contentType: 'application/pdf' });
}
