import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '../../../..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const stripComments = (conf: string) => conf.split('\n').map(l => l.replace(/#.*$/, '')).join('\n');

/** Bloques `nombre { ... }` de primer nivel dentro de `body` (sin anidar), con su cabecera. */
function blocks(body: string, name: RegExp): { head: string; body: string }[] {
  const out: { head: string; body: string }[] = [];
  const re = new RegExp(`(${name.source})[^{;]*\\{`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    let depth = 1; let i = re.lastIndex;
    for (; i < body.length && depth > 0; i++) depth += body[i] === '{' ? 1 : body[i] === '}' ? -1 : 0;
    out.push({ head: m[0], body: body.slice(re.lastIndex, i - 1) });
    re.lastIndex = i;
  }
  return out;
}

const REQUIRED = [
  /add_header Strict-Transport-Security "max-age=\d{7,}[^"]*" always;/,
  /add_header Content-Security-Policy "[^"]+" always;/,
  /add_header X-Content-Type-Options "nosniff" always;/,
  /add_header Referrer-Policy "no-referrer" always;/,
];

function csp(conf: string): Record<string, string[]> {
  const value = /add_header Content-Security-Policy "([^"]+)"/.exec(conf)![1];
  return Object.fromEntries(value.split(';').map(d => d.trim().split(/\s+/)).filter(d => d[0]).map(([k, ...v]) => [k, v]));
}

function expectSecureServer(server: string) {
  for (const re of REQUIRED) expect(server).toMatch(re);
  // nginx solo hereda add_header si el location no define ninguno: quien defina los suyos debe repetirlas
  for (const loc of blocks(server, /location/)) {
    if (/add_header/.test(loc.body)) for (const re of REQUIRED) expect({ location: loc.head, ok: re.test(loc.body) }).toEqual({ location: loc.head, ok: true });
  }
}

function expectSpaCsp(conf: string) {
  const p = csp(conf);
  expect(p['default-src']).toEqual(["'self'"]);
  expect(p['frame-ancestors']).toEqual(["'none'"]);
  expect(p['object-src']).toEqual(["'none'"]);
  expect(p['script-src']).toContain("'self'");
  expect(p['script-src']).not.toContain("'unsafe-inline'");
  expect(p['script-src']).not.toContain("'unsafe-eval'");
  expect(p['worker-src']).toContain("'self'");                 // worker de pdf.js (.mjs) y Service Worker
  expect(p['img-src']).toEqual(expect.arrayContaining(["'self'", 'data:', 'blob:']));
  expect(p['connect-src']).toEqual(expect.arrayContaining(["'self'", 'ws:', 'wss:']));   // Socket.io
  // Sin nube: ninguna directiva admite un origen externo (antes, Google Fonts en style-src y font-src)
  for (const [directive, sources] of Object.entries(p)) {
    expect({ directive, external: sources.filter((s) => /^https?:|\./.test(s) && !s.startsWith("'")) }).toEqual({ directive, external: [] });
  }
}

/** Regresión de M6: cabeceras de seguridad en el proxy y en el contenedor del frontend. */
describe('M6 · cabeceras de seguridad en nginx', () => {
  describe('nginx-proxy.conf', () => {
    const conf = stripComments(read('nginx-proxy.conf'));
    const servers = blocks(conf, /server/);
    const https = servers.find(s => /listen\s+443\s+ssl/.test(s.body))!;
    const http = servers.find(s => /listen\s+80;/.test(s.body))!;

    it('server_tokens off', () => expect(conf).toMatch(/^\s*server_tokens off;/m));

    it('el servidor HTTPS fija HSTS, CSP, nosniff y Referrer-Policy (también en errores: always)', () => {
      expect(https).toBeDefined();
      expectSecureServer(https.body);
      expect(https.body).toMatch(/add_header X-Frame-Options "DENY" always;/);
    });

    it('CSP compatible con la SPA, pdf.js y Socket.io, sin permitir marcos', () => expectSpaCsp(https.body));

    it('oculta las cabeceras del backend/frontend para no duplicarlas', () => {
      for (const h of ['Strict-Transport-Security', 'Content-Security-Policy', 'X-Content-Type-Options', 'Referrer-Policy', 'X-Frame-Options']) {
        expect(https.body).toContain(`proxy_hide_header ${h};`);
      }
    });

    it('el redirect HTTP→HTTPS respeta HTTPS_PORT (plantilla procesada al arrancar)', () => {
      expect(http.body).toMatch(/return 301 https:\/\/\$host\$https_port_suffix\$request_uri;/);
      const map = blocks(conf, /map "\$\{HTTPS_PORT\}" \$https_port_suffix/)[0];
      expect(map.body).toMatch(/"443"\s+"";/);
      expect(map.body).toMatch(/default\s+":\$\{HTTPS_PORT\}";/);
    });

    it('docker-compose monta el archivo como plantilla y pasa solo HTTPS_PORT', () => {
      const compose = read('docker-compose.yml');
      expect(compose).toContain('./nginx-proxy.conf:/etc/nginx/templates/default.conf.template:ro');
      expect(compose).toContain('- HTTPS_PORT=${HTTPS_PORT:-443}');
      expect(compose).toContain('- NGINX_ENVSUBST_FILTER=^HTTPS_PORT$$');
      expect(compose).toMatch(/tmpfs:[\s\S]*- \/etc\/nginx\/conf\.d\n/);
    });
  });

  describe('frontend-tablet/nginx.conf (contenedor en 8080)', () => {
    const conf = stripComments(read('frontend-tablet/nginx.conf'));
    const server = blocks(conf, /server/)[0];

    it('el Dockerfile instala este archivo', () => {
      expect(read('frontend-tablet/Dockerfile')).toMatch(/COPY nginx\.conf \/etc\/nginx\/conf\.d\/default\.conf/);
    });

    it('server_tokens off y cabeceras de seguridad, repetidas en el location del worker .mjs', () => {
      expect(conf).toMatch(/^\s*server_tokens off;/m);
      expect(server.body).toMatch(/listen 8080;/);
      expectSecureServer(server.body);
      const mjs = blocks(server.body, /location ~\* \\\.mjs\$/)[0];
      expect(mjs.body).toContain('add_header Cache-Control');
    });

    it('la CSP coincide con la del proxy', () => {
      expectSpaCsp(server.body);
      expect(csp(server.body)).toEqual(csp(stripComments(read('nginx-proxy.conf'))));
    });
  });
});
