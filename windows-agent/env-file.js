const fs = require('fs');
const path = require('path');

/**
 * Carga un archivo .env (KEY=VALUE) sin dependencias. No sobrescribe variables ya definidas en el entorno.
 * Busca en el directorio de trabajo y junto al ejecutable (el instalador escribe ahí API_BASE_URL, TENANT_ID y AGENT_KEY).
 */
function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    out[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
  return out;
}

function loadEnvFile(dirs = [process.cwd(), path.dirname(process.execPath)], env = process.env) {
  for (const dir of new Set(dirs)) {
    const file = path.join(dir, '.env');
    if (!fs.existsSync(file)) continue;
    const values = parseEnv(fs.readFileSync(file, 'utf8'));
    for (const [key, value] of Object.entries(values)) {
      if (!(key in env)) env[key] = value;
    }
    return file;
  }
  return null;
}

module.exports = { parseEnv, loadEnvFile };
