import '../test-db';
import fs from 'fs';
import type { Router } from 'express';
import { removeTestDb } from '../test-db';
import { api, prisma } from '../helpers';
import apiV1Routes from '../../routes/api-v1.routes';
import { buildOpenApiSpec } from '../../services/openapi';
import { OPENAPI_EXPORT_BASE_URL, OPENAPI_PATH, renderOpenApi } from '../../gen-openapi';

/**
 * T-00.8 · docs/contracts/openapi.json
 *
 * 1. El archivo versionado es exactamente lo que genera `npm run gen:openapi` desde backend/src/services/openapi.ts
 *    (que a su vez es lo que sirve cada instalación en GET /api/v1/openapi.json).
 * 2. Hoy openapi.ts se escribe a mano: para que no se desvíe de la API real, cada ruta de la API v1 registrada en
 *    Express debe aparecer en el documento y cada operación del documento debe existir en Express.
 * 3. El documento es coherente por dentro (referencias resueltas, parámetros de ruta declarados).
 */

afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

// ── Rutas registradas en Express ──────────────────────────────────────────

interface ExpressLayer {
  route?: { path: string; methods: Record<string, boolean> };
  name: string;
  regexp: RegExp & { fast_slash?: boolean };
  handle: { stack?: ExpressLayer[] };
}

/** Prefijo de montaje de un `router.use('/x', subrouter)` (Express 4 solo lo guarda como expresión regular). */
function mountPath(layer: ExpressLayer): string {
  if (layer.regexp.fast_slash) return '';
  const match = /^\/\^((?:\\\/[^\\/?()]+)+)\\\/\?\(\?=\\\/\|\$\)\/i$/.exec(String(layer.regexp));
  if (!match) throw new Error(`No se pudo leer el prefijo de montaje de ${String(layer.regexp)}: ajuste mountPath().`);
  return match[1].replace(/\\\//g, '/');
}

function collectRoutes(stack: ExpressLayer[], prefix = ''): string[] {
  const found: string[] = [];
  for (const layer of stack) {
    if (layer.route) {
      const full = `${prefix}${layer.route.path}`.replace(/\/+$/, '') || '/';
      for (const method of Object.keys(layer.route.methods).filter(m => layer.route!.methods[m])) {
        found.push(`${method.toUpperCase()} ${full.replace(/:([A-Za-z0-9_]+)/g, '{$1}')}`);
      }
    } else if (layer.name === 'router' && layer.handle.stack) {
      found.push(...collectRoutes(layer.handle.stack, `${prefix}${mountPath(layer)}`));
    }
  }
  return found;
}

const expressRoutes = () => collectRoutes((apiV1Routes as unknown as Router & { stack: ExpressLayer[] }).stack).sort();

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
function openApiOperations(spec: { paths: Record<string, Record<string, unknown>> }): string[] {
  return Object.entries(spec.paths)
    .flatMap(([p, item]) => Object.keys(item).filter(k => HTTP_METHODS.includes(k)).map(m => `${m.toUpperCase()} ${p}`))
    .sort();
}

/** Rutas que Express sirve y que, a propósito, el documento no describe (es el propio documento). */
const SERVED_BUT_NOT_DESCRIBED = ['GET /openapi.json'];

describe('OpenAPI · archivo versionado', () => {
  it('docs/contracts/openapi.json coincide con lo que genera openapi.ts (npm run gen:openapi)', () => {
    expect(fs.existsSync(OPENAPI_PATH)).toBe(true);
    const versioned = fs.readFileSync(OPENAPI_PATH, 'utf8');
    // Un solo mensaje claro si diverge, no un diff de miles de caracteres
    expect({ alDia: versioned === renderOpenApi(), aviso: 'ejecute `npm run gen:openapi` en backend/ y suba docs/contracts/openapi.json' })
      .toEqual({ alDia: true, aviso: 'ejecute `npm run gen:openapi` en backend/ y suba docs/contracts/openapi.json' });
  });

  it('GET /api/v1/openapi.json sirve el mismo documento (salvo la URL base de cada instalación)', async () => {
    const res = await api().get('/api/v1/openapi.json');
    expect(res.status).toBe(200);
    const versioned = JSON.parse(fs.readFileSync(OPENAPI_PATH, 'utf8')) as { servers: unknown };
    expect({ ...res.body, servers: undefined }).toEqual({ ...versioned, servers: undefined });
    expect(versioned.servers).toEqual([{ url: `${OPENAPI_EXPORT_BASE_URL}/api/v1` }]);
    expect(res.body.servers).toHaveLength(1);
    expect(res.body.servers[0].url).toMatch(/\/api\/v1$/);
  });
});

describe('OpenAPI · paridad con las rutas de Express (API v1)', () => {
  const spec = buildOpenApiSpec(OPENAPI_EXPORT_BASE_URL) as unknown as { paths: Record<string, Record<string, unknown>> };

  it('el recorrido de Express encuentra las rutas conocidas (el test no está vacío)', () => {
    expect(expressRoutes()).toEqual(expect.arrayContaining(['POST /documents', 'GET /documents/{id}', 'DELETE /webhooks/{id}']));
    expect(expressRoutes().length).toBeGreaterThanOrEqual(9);
  });

  it('cada ruta registrada en Express aparece en el OpenAPI', () => {
    const described = new Set(openApiOperations(spec));
    const missing = expressRoutes().filter(r => !described.has(r) && !SERVED_BUT_NOT_DESCRIBED.includes(r));
    expect(missing).toEqual([]);
  });

  it('cada operación del OpenAPI existe en Express', () => {
    const registered = new Set(expressRoutes());
    const phantom = openApiOperations(spec).filter(o => !registered.has(o));
    expect(phantom).toEqual([]);
  });

  it('las únicas rutas servidas sin describir son las previstas', () => {
    const described = new Set(openApiOperations(spec));
    expect(expressRoutes().filter(r => !described.has(r))).toEqual(SERVED_BUT_NOT_DESCRIBED);
  });
});

describe('OpenAPI · coherencia interna', () => {
  const spec = buildOpenApiSpec(OPENAPI_EXPORT_BASE_URL) as unknown as Record<string, unknown> & {
    openapi: string; info: { title: string; version: string }; paths: Record<string, Record<string, { security?: unknown[]; parameters?: Array<{ name: string; in: string }>; responses?: Record<string, unknown> }>>;
  };

  it('es OpenAPI 3.1 con título y versión', () => {
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.info.title).toMatch(/API v1/);
    expect(spec.info.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('todas las referencias $ref apuntan a algo que existe en el documento', () => {
    const refs: string[] = [];
    const walk = (node: unknown) => {
      if (Array.isArray(node)) node.forEach(walk);
      else if (node && typeof node === 'object') {
        for (const [k, v] of Object.entries(node)) { if (k === '$ref' && typeof v === 'string') refs.push(v); else walk(v); }
      }
    };
    walk(spec);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref.startsWith('#/')).toBe(true);
      const target = ref.slice(2).split('/').reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], spec);
      expect({ ref, existe: target !== undefined }).toEqual({ ref, existe: true });
    }
  });

  it('cada operación declara seguridad y respuestas, y declara todos sus parámetros de ruta', () => {
    for (const [p, item] of Object.entries(spec.paths)) {
      for (const [method, op] of Object.entries(item)) {
        const id = `${method.toUpperCase()} ${p}`;
        expect({ id, seguridad: Array.isArray(op.security) && op.security.length > 0 }).toEqual({ id, seguridad: true });
        expect({ id, respuestas: Object.keys(op.responses ?? {}).length > 0 }).toEqual({ id, respuestas: true });
        const inPath = [...p.matchAll(/\{([^}]+)\}/g)].map(m => m[1]).sort();
        const declared = (op.parameters ?? []).filter(x => x.in === 'path').map(x => x.name).sort();
        expect({ id, parametros: declared }).toEqual({ id, parametros: inPath });
      }
    }
  });
});
