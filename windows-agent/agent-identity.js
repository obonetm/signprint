// Identidad del agente por certificado de cliente (PD-05, T-05.1/T-05.2/T-05.4, ADR-0014).
//
// El agente genera su par de claves EN EL PROPIO PC (la clave privada nunca sale de él), pide su certificado con una CSR
// y un código de un solo uso, y desde entonces se autentica por mTLS. La clave se guarda cifrada con DPAPI en ámbito de
// máquina (inútil copiada a otro equipo) en un directorio de ProgramData cuya ACL solo admite a SYSTEM y a la cuenta del
// servicio. Sin dependencias nativas: DPAPI e icacls se invocan a través de PowerShell/Windows.
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const path = require('path');
const { execFileSync } = require('child_process');

const KEY_FILE = 'agent.key.dpapi';
const CERT_FILE = 'agent.crt';
const CA_FILE = 'agent-ca.crt';
const META_FILE = 'agent.json';

/** Directorio de datos del agente: AGENT_DATA_DIR o, en Windows, C:\ProgramData\ClinicalPrintSign. */
function dataDir(env = process.env, platform = process.platform) {
  if (env.AGENT_DATA_DIR) return env.AGENT_DATA_DIR;
  const base = platform === 'win32' ? (env.ProgramData || 'C:\\ProgramData') : path.join(process.cwd(), 'agent-data');
  return platform === 'win32' ? path.join(base, 'ClinicalPrintSign') : base;
}

const PS_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'];

/**
 * Protector DPAPI de máquina (LocalMachine) vía PowerShell. Los datos viajan por stdin en base64 (nada en la línea de
 * comandos ni en archivos temporales). `run` es inyectable para las pruebas.
 */
function dpapiProtector(run = execFileSync) {
  const script = (method) =>
    `Add-Type -AssemblyName System.Security; $in=[Console]::In.ReadToEnd().Trim(); ` +
    `$b=[Convert]::FromBase64String($in); ` +
    `[Console]::Out.Write([Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::${method}($b,$null,'LocalMachine')))`;
  const call = (method, buf) =>
    Buffer.from(String(run('powershell.exe', [...PS_ARGS, script(method)], { input: buf.toString('base64'), encoding: 'utf8', windowsHide: true })).trim(), 'base64');
  return { protect: (buf) => call('Protect', buf), unprotect: (buf) => call('Unprotect', buf) };
}

/**
 * Deja el directorio accesible solo a las cuentas indicadas (SYSTEM y la cuenta del servicio por defecto): quita la herencia
 * y concede control total a cada una. `run` es inyectable para las pruebas.
 */
function restrictDirectory(dir, principals = ['NT AUTHORITY\\SYSTEM', 'NT SERVICE\\ClinicSignAgent'], run = execFileSync) {
  // Primero las concesiones y después se quita la herencia: si una cuenta no existe, el comando falla SIN dejar el
  // directorio sin ninguna entrada de acceso (ni siquiera para quien lo creó)
  for (const principal of principals) {
    run('icacls.exe', [dir, '/grant:r', `${principal}:(OI)(CI)F`], { windowsHide: true });
  }
  run('icacls.exe', [dir, '/inheritance:r'], { windowsHide: true });
}

function writePrivateFile(file, data) {
  fs.writeFileSync(file, data, { mode: 0o600 });
}

/** Genera el par de claves EC P-256 y la CSR (el sujeto es irrelevante: el servidor lo ignora y fija el suyo). */
async function generateKeyAndCsr() {
  // @peculiar/x509 solo se carga al registrar: el servicio en marcha no lo necesita
  const x509 = require('@peculiar/x509');
  const alg = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
  const keys = await crypto.webcrypto.subtle.generateKey(alg, true, ['sign', 'verify']);
  const pkcs8 = Buffer.from(await crypto.webcrypto.subtle.exportKey('pkcs8', keys.privateKey));
  const csr = await x509.Pkcs10CertificateRequestGenerator.create({ name: 'CN=clinicsign-agent', keys, signingAlgorithm: alg }, crypto.webcrypto);
  return { privateKeyDer: pkcs8, csrPem: csr.toString('pem') };
}

function pemFromDer(der) {
  return `-----BEGIN PRIVATE KEY-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
}

/**
 * Registro del agente (POST /api/v1/agents/enroll). Solo si el servidor responde 201 se guardan la clave (cifrada), el
 * certificado y la CA; un fallo (código usado, caducado, red) no deja nada a medias.
 * @param {object} o { apiBaseUrl, code, hostname, version, dir, protector, post, restrict }
 *   `post(url, body)` devuelve { status, data } (por defecto axios con el agente HTTPS indicado).
 */
async function enroll({ apiBaseUrl, code, hostname, version, dir, protector, post, restrict = restrictDirectory }) {
  if (!apiBaseUrl) throw new Error('falta API_BASE_URL');
  if (!code) throw new Error('falta el código de registro');
  fs.mkdirSync(dir, { recursive: true });
  restrict(dir);

  const { privateKeyDer, csrPem } = await generateKeyAndCsr();
  const res = await post(`${apiBaseUrl.replace(/\/+$/, '')}/api/v1/agents/enroll`, { code, csr: csrPem, hostname, agentVersion: version });
  if (res.status !== 201 || !res.data || !res.data.certificate) throw new Error(`el servidor no emitió el certificado (${res.status})`);

  writePrivateFile(path.join(dir, KEY_FILE), protector.protect(privateKeyDer));
  fs.writeFileSync(path.join(dir, CERT_FILE), res.data.certificate);
  fs.writeFileSync(path.join(dir, CA_FILE), res.data.caCertificate || '');
  fs.writeFileSync(path.join(dir, META_FILE), JSON.stringify({ agentId: res.data.agentId, tenantId: res.data.tenantId, notAfter: res.data.notAfter }));
  return { agentId: res.data.agentId, tenantId: res.data.tenantId, notAfter: res.data.notAfter };
}

/** Identidad guardada o null si el agente aún no está registrado. Lanza si hay archivos pero no se pueden leer. */
function loadIdentity({ dir, protector }) {
  const keyFile = path.join(dir, KEY_FILE);
  const certFile = path.join(dir, CERT_FILE);
  if (!fs.existsSync(keyFile) || !fs.existsSync(certFile)) return null;
  const keyDer = protector.unprotect(fs.readFileSync(keyFile));
  const meta = JSON.parse(fs.readFileSync(path.join(dir, META_FILE), 'utf8'));
  return { key: pemFromDer(keyDer), cert: fs.readFileSync(certFile, 'utf8'), meta };
}

/** Agente HTTPS con el certificado de cliente; `ca` es la CA del servidor (AGENT_CA_FILE) además de las públicas. */
function httpsAgentWithIdentity(identity, serverCaPem) {
  const ca = serverCaPem ? [serverCaPem, ...require('tls').rootCertificates] : undefined;
  return new https.Agent({ key: identity.key, cert: identity.cert, ...(ca ? { ca } : {}) });
}

/** Días que le quedan al certificado (para avisar de la renovación). */
function daysUntilExpiry(meta, now = Date.now()) {
  return Math.floor((new Date(meta.notAfter).getTime() - now) / 86_400_000);
}

module.exports = {
  dataDir, dpapiProtector, restrictDirectory, enroll, loadIdentity, httpsAgentWithIdentity, daysUntilExpiry,
  KEY_FILE, CERT_FILE, CA_FILE, META_FILE,
};
