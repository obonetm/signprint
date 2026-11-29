// `windows-agent.exe --enroll <código> [--server https://servidor]` (PD-05, T-05.4b): lo ejecuta el MSI tras instalar.
// Genera la clave en este PC, pide el certificado con el código de un solo uso de IT y guarda la identidad cifrada
// (agent-identity.js). No imprime ni registra la clave ni el código.
const axios = require('axios');
const os = require('os');
const { httpsAgentFor } = require('./agent-lib');
const identity = require('./agent-identity');

function argValue(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function main(argv = process.argv, env = process.env) {
  const code = argValue(argv, '--enroll');
  if (!code || code.startsWith('--')) throw new Error('uso: windows-agent.exe --enroll <código> [--server https://servidor]');
  const apiBaseUrl = argValue(argv, '--server') || env.API_BASE_URL;
  const httpsAgent = httpsAgentFor(env.AGENT_CA_FILE);
  const out = await identity.enroll({
    apiBaseUrl,
    code,
    hostname: os.hostname(),
    version: require('./package.json').version,
    dir: identity.dataDir(env),
    protector: identity.dpapiProtector(),
    post: (url, body) => axios.post(url, body, { httpsAgent: httpsAgent || undefined, timeout: 30000, validateStatus: () => true }),
  });
  console.log(`Agente registrado (${out.agentId}). Certificado válido hasta ${out.notAfter}.`);
}

module.exports = { main };
