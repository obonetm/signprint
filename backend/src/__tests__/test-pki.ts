import { createPrivateKey, KeyObject, X509Certificate } from 'crypto';
import fs from 'fs';
import path from 'path';

/**
 * PKI de prueba compartida (tests/pki/, T-00.3) para los tests de jest. SOLO PRUEBAS, SIN VALIDEZ LEGAL.
 *
 * Lee los mismos archivos que las fixtures de pytest: generated/manifest.json, certs/, keys/, chains/ y
 * trust-roots.pem. No genera nada: si cambia la PKI, se regenera con `python tests/pki/generate.py`.
 * Nunca la use fuera de los tests (ni en el modo demo ni como CA interna).
 */

/** Directorio por defecto: <repo>/tests/pki/generated. Se puede cambiar con CLINICSIGN_TEST_PKI_DIR. */
export const DEFAULT_TEST_PKI_DIR = path.resolve(__dirname, '../../../tests/pki/generated');

export type TestPkiEntityName =
  | 'root-ca'
  | 'intermediate-ca'
  | 'agents-ca'
  | 'department-seal'
  | 'department-seal-revoked'
  | 'tls-server'
  | 'tsa'
  | 'ocsp-responder'
  | 'agent-client';

export interface TestPkiEntity {
  description: string;
  profile: 'root-ca' | 'sub-ca' | 'seal' | 'tls-server' | 'tls-client' | 'tsa' | 'ocsp';
  subject: string;
  issuer: TestPkiEntityName | null;
  serialHex: string;
  notBefore: string;
  notAfter: string;
  isCa: boolean;
  certificate: string;
  privateKey: string;
  chain: string | null;
  ocspUrl: string | null;
  ocspSigner: TestPkiEntityName | null;
  revocation: { revokedAt: string; reason: string } | null;
}

export interface TestPkiManifest {
  notice: string;
  generator: string;
  aiaBaseUrl: string;
  tsaPath: string;
  trustRoots: string;
  entities: Record<TestPkiEntityName, TestPkiEntity>;
}

/** Opciones para tls.createServer / https.createServer o https.request (PEM). */
export interface TestTlsOptions {
  key: string;
  /** Certificado y sus CA intermedias (sin la raíz). */
  cert: string;
  /** Raíz de prueba en la que confiar. */
  ca: string;
}

export interface TestPki {
  readonly dir: string;
  readonly manifest: TestPkiManifest;
  names(): TestPkiEntityName[];
  entity(name: TestPkiEntityName): TestPkiEntity;
  certificatePem(name: TestPkiEntityName): string;
  certificate(name: TestPkiEntityName): X509Certificate;
  privateKeyPem(name: TestPkiEntityName): string;
  privateKey(name: TestPkiEntityName): KeyObject;
  /** Certificado + CA intermedias (PEM, sin la raíz). */
  chainPem(name: TestPkiEntityName): string;
  /** Desde el certificado hasta la raíz, ambos incluidos. */
  chain(name: TestPkiEntityName): X509Certificate[];
  trustRootsPem(): string;
  /** Servidor TLS de prueba (localhost, *.clinicsign.test, 127.0.0.1, ::1). */
  tlsServerOptions(): TestTlsOptions;
  /** Cliente TLS (por defecto el agente de ejemplo emitido por la CA de agentes). */
  tlsClientOptions(name?: TestPkiEntityName): TestTlsOptions;
}

const cache = new Map<string, TestPki>();

export function loadTestPki(dir: string = process.env.CLINICSIGN_TEST_PKI_DIR ?? DEFAULT_TEST_PKI_DIR): TestPki {
  const resolved = path.resolve(dir);
  const cached = cache.get(resolved);
  if (cached) return cached;

  const manifestPath = path.join(resolved, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`No existe ${manifestPath}. Genere la PKI de prueba con \`python tests/pki/generate.py\`.`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as TestPkiManifest;
  const read = (rel: string) => fs.readFileSync(path.join(resolved, rel), 'utf8');

  const entity = (name: TestPkiEntityName): TestPkiEntity => {
    const found = manifest.entities[name];
    if (!found) throw new Error(`La PKI de prueba no tiene la entidad '${name}'`);
    return found;
  };
  const certificatePem = (name: TestPkiEntityName) => read(entity(name).certificate);
  const privateKeyPem = (name: TestPkiEntityName) => read(entity(name).privateKey);
  const chainPem = (name: TestPkiEntityName) => {
    const rel = entity(name).chain;
    if (rel === null) throw new Error(`'${name}' es la raíz: no tiene archivo de cadena`);
    return read(rel);
  };
  const chainNames = (name: TestPkiEntityName): TestPkiEntityName[] => {
    const out: TestPkiEntityName[] = [name];
    for (let issuer = entity(name).issuer; issuer !== null; issuer = entity(issuer).issuer) out.push(issuer);
    return out;
  };
  const trustRootsPem = () => read(manifest.trustRoots);
  const tlsOptions = (name: TestPkiEntityName): TestTlsOptions => ({
    key: privateKeyPem(name),
    cert: chainPem(name),
    ca: trustRootsPem(),
  });

  const pki: TestPki = {
    dir: resolved,
    manifest,
    names: () => Object.keys(manifest.entities) as TestPkiEntityName[],
    entity,
    certificatePem,
    certificate: (name) => new X509Certificate(certificatePem(name)),
    privateKeyPem,
    privateKey: (name) => createPrivateKey(privateKeyPem(name)),
    chainPem,
    chain: (name) => chainNames(name).map((n) => new X509Certificate(certificatePem(n))),
    trustRootsPem,
    tlsServerOptions: () => tlsOptions('tls-server'),
    tlsClientOptions: (name = 'agent-client') => tlsOptions(name),
  };
  cache.set(resolved, pki);
  return pki;
}
