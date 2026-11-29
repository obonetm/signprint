import crypto from 'crypto';
import fs from 'fs';
import * as x509 from '@peculiar/x509';
import { AppError } from '../errors';
import { config } from '../config-schema';

/**
 * CA intermedia de agentes (PD-05, T-05.1): emite el certificado de cliente (mTLS) de cada agente Windows a partir de
 * su CSR. La clave de la CA es un Docker secret (AGENT_CA_KEY_FILE) y el certificado de la CA, AGENT_CA_CERT_FILE.
 * No hay criptografía propia: @peculiar/x509 (X.509/PKCS#10 sobre WebCrypto) y node:crypto.
 *
 * El certificado lleva el departamento y el agente en el SAN como URI (el servidor usa SOLO esos valores, nunca lo
 * que diga el agente) y no copia nada del sujeto de la CSR.
 */

export const AGENT_CERT_VALIDITY_DAYS = 365;
const TENANT_URI_PREFIX = 'urn:clinicsign:tenant:';
const AGENT_URI_PREFIX = 'urn:clinicsign:agent:';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const webcrypto = crypto.webcrypto;

interface LoadedCa {
  cert: x509.X509Certificate;
  nodeCert: crypto.X509Certificate;
  signingKey: crypto.webcrypto.CryptoKey;
  signingAlgorithm: crypto.webcrypto.RsaHashedImportParams | (crypto.webcrypto.EcKeyImportParams & { hash: string });
}

let cached: { key: string; cert: string; ca: Promise<LoadedCa> } | null = null;

function readConfigured(): { keyFile: string; certFile: string } {
  const keyFile = config.agentCaKeyFile;
  const certFile = config.agentCaCertFile;
  if (!keyFile || !certFile) {
    throw new AppError('La CA de agentes no está configurada (AGENT_CA_KEY_FILE y AGENT_CA_CERT_FILE).', 503, 'AGENT_CA_NOT_CONFIGURED');
  }
  return { keyFile, certFile };
}

async function loadCa(keyFile: string, certFile: string): Promise<LoadedCa> {
  const certPem = fs.readFileSync(certFile, 'utf8');
  const keyObject = crypto.createPrivateKey(fs.readFileSync(keyFile, 'utf8'));
  const nodeCert = new crypto.X509Certificate(certPem);
  if (!nodeCert.ca) throw new Error('AGENT_CA_CERT_FILE no es un certificado de CA.');
  if (!nodeCert.checkPrivateKey(keyObject)) throw new Error('AGENT_CA_KEY_FILE no corresponde a AGENT_CA_CERT_FILE.');
  if (new Date(nodeCert.validTo).getTime() < Date.now()) throw new Error('El certificado de la CA de agentes ha caducado.');

  const pkcs8 = keyObject.export({ type: 'pkcs8', format: 'der' });
  let signingAlgorithm: LoadedCa['signingAlgorithm'];
  if (keyObject.asymmetricKeyType === 'rsa') {
    signingAlgorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  } else if (keyObject.asymmetricKeyType === 'ec') {
    const curve = keyObject.asymmetricKeyDetails?.namedCurve;
    signingAlgorithm = { name: 'ECDSA', namedCurve: curve === 'secp384r1' ? 'P-384' : 'P-256', hash: 'SHA-256' };
  } else {
    throw new Error('La clave de la CA de agentes debe ser RSA o EC.');
  }
  const signingKey = await webcrypto.subtle.importKey('pkcs8', pkcs8, signingAlgorithm, false, ['sign']);
  return { cert: new x509.X509Certificate(certPem), nodeCert, signingKey, signingAlgorithm };
}

/** CA de agentes cargada (una vez por proceso y configuración). */
export async function getAgentCa(): Promise<LoadedCa> {
  const { keyFile, certFile } = readConfigured();
  if (!cached || cached.key !== keyFile || cached.cert !== certFile) {
    const ca = loadCa(keyFile, certFile);
    cached = { key: keyFile, cert: certFile, ca };
    ca.catch(() => { cached = null; });
  }
  try {
    return await cached.ca;
  } catch (error) {
    throw new AppError(`CA de agentes no válida: ${(error as Error).message}`, 503, 'AGENT_CA_INVALID');
  }
}

/** Certificado (PEM) de la CA de agentes, para que el agente confíe en ella y para la cadena de mTLS. */
export async function getAgentCaCertificatePem(): Promise<string> {
  return (await getAgentCa()).cert.toString('pem');
}

/** Valida una CSR PKCS#10: firma propia correcta y clave RSA >= 2048 o EC P-256/P-384. Devuelve el objeto parseado. */
export async function parseAndValidateCsr(csrPem: unknown): Promise<x509.Pkcs10CertificateRequest> {
  if (typeof csrPem !== 'string' || csrPem.length === 0 || csrPem.length > 8192 || !/-----BEGIN CERTIFICATE REQUEST-----/.test(csrPem)) {
    throw new AppError('La CSR no es válida (se espera PEM PKCS#10).', 400, 'INVALID_CSR');
  }
  let csr: x509.Pkcs10CertificateRequest;
  try {
    csr = new x509.Pkcs10CertificateRequest(csrPem);
  } catch {
    throw new AppError('La CSR no es válida (se espera PEM PKCS#10).', 400, 'INVALID_CSR');
  }
  if (!(await csr.verify())) throw new AppError('La firma de la CSR no es válida.', 400, 'INVALID_CSR');

  const algorithm = csr.publicKey.algorithm as crypto.webcrypto.RsaHashedKeyAlgorithm & crypto.webcrypto.EcKeyAlgorithm;
  const okRsa = algorithm.name === 'RSASSA-PKCS1-v1_5' && algorithm.modulusLength >= 2048;
  const okEc = algorithm.name === 'ECDSA' && (algorithm.namedCurve === 'P-256' || algorithm.namedCurve === 'P-384');
  if (!okRsa && !okEc) {
    throw new AppError('Clave de la CSR no admitida: RSA de al menos 2048 bits o EC P-256/P-384.', 400, 'INVALID_CSR_KEY');
  }
  return csr;
}

export interface IssuedAgentCertificate {
  certificatePem: string;
  serialHex: string;
  notAfter: Date;
}

/** Emite el certificado de cliente de un agente: SAN con tenantId y agentId, un año (sin pasar de la caducidad de la CA). */
export async function issueAgentCertificate(csr: x509.Pkcs10CertificateRequest, tenantId: string, agentId: string): Promise<IssuedAgentCertificate> {
  if (!UUID_RE.test(tenantId) || !UUID_RE.test(agentId)) throw new Error('tenantId y agentId deben ser UUID en minúsculas.');
  const ca = await getAgentCa();

  const notBefore = new Date(Date.now() - 60_000); // margen por relojes desajustados
  const caNotAfter = new Date(ca.nodeCert.validTo);
  const notAfter = new Date(Math.min(Date.now() + AGENT_CERT_VALIDITY_DAYS * 24 * 3600 * 1000, caNotAfter.getTime()));

  const serial = crypto.randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40; // positivo y sin ceros a la izquierda
  const serialHex = serial.toString('hex');

  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: serialHex,
    subject: `CN=agent-${agentId}, O=ClinicSign`,
    issuer: ca.cert.subject,
    notBefore,
    notAfter,
    signingAlgorithm: ca.signingAlgorithm,
    publicKey: csr.publicKey,
    signingKey: ca.signingKey,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.clientAuth], false),
      await x509.SubjectKeyIdentifierExtension.create(csr.publicKey, false, webcrypto),
      await x509.AuthorityKeyIdentifierExtension.create(ca.cert, false, webcrypto),
      new x509.SubjectAlternativeNameExtension([
        { type: 'url', value: `${TENANT_URI_PREFIX}${tenantId}` },
        { type: 'url', value: `${AGENT_URI_PREFIX}${agentId}` },
      ], false),
    ],
  }, webcrypto);

  return { certificatePem: cert.toString('pem'), serialHex, notAfter };
}

export interface AgentCertificateIdentity {
  tenantId: string;
  agentId: string;
  serialHex: string;
  notAfter: Date;
}

/**
 * Comprueba un certificado de agente (PEM): firmado por la CA de agentes, vigente y con tenantId y agentId en el SAN.
 * No consulta la revocación (eso es de `authenticateAgentCertificate` en agent.service, que usa la BD).
 */
export async function verifyAgentCertificate(certPem: string): Promise<AgentCertificateIdentity | null> {
  const ca = await getAgentCa();
  let cert: x509.X509Certificate;
  try {
    cert = new x509.X509Certificate(certPem);
  } catch {
    return null;
  }
  const now = new Date();
  if (now < cert.notBefore || now > cert.notAfter) return null;
  if (!(await cert.verify({ publicKey: ca.cert, signatureOnly: true }, webcrypto))) return null;

  const eku = cert.getExtension(x509.ExtendedKeyUsageExtension);
  if (!eku || !eku.usages.includes(x509.ExtendedKeyUsage.clientAuth)) return null;
  const bc = cert.getExtension(x509.BasicConstraintsExtension);
  if (bc?.ca) return null;

  const san = cert.getExtension(x509.SubjectAlternativeNameExtension);
  const uris = (san?.names.items ?? []).filter(n => n.type === 'url').map(n => n.value);
  const tenants = uris.filter(u => u.startsWith(TENANT_URI_PREFIX)).map(u => u.slice(TENANT_URI_PREFIX.length));
  const agents = uris.filter(u => u.startsWith(AGENT_URI_PREFIX)).map(u => u.slice(AGENT_URI_PREFIX.length));
  if (tenants.length !== 1 || agents.length !== 1 || !UUID_RE.test(tenants[0]) || !UUID_RE.test(agents[0])) return null;

  return { tenantId: tenants[0], agentId: agents[0], serialHex: cert.serialNumber.toLowerCase(), notAfter: cert.notAfter };
}
