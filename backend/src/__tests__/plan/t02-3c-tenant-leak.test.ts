import { removeTestDb } from '../test-db';
import type { Express } from 'express';
import { api, deviceTokenOf, makeTenant, makeUser, prisma, sessionFor, jsonOf } from '../helpers';
import { app } from '../../app';
import { runAsTenant } from '../../lib/tenant-context';
import { createApiKey } from '../../services/api-key.service';

/**
 * T-02.3c · Fuga entre departamentos, ruta a ruta (PD-02, ADR-0011).
 *
 * Recorre TODAS las rutas del router de Express (la lista se genera, no se escribe a mano: una ruta nueva entra sola)
 * y las llama autenticado como el departamento A con los identificadores de los datos de B. Comprueba que:
 * 1. ninguna respuesta contiene datos de B (marcas únicas en sus filas);
 * 2. ninguna petición cambia una sola fila de B (huella de todas sus tablas antes y después).
 * Se repite con una clave de la API v1 de A.
 */
afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

interface RouteInfo { method: string; path: string }

interface Layer {
  route?: { path: string; methods: Record<string, boolean> };
  name?: string;
  regexp?: RegExp;
  handle?: { stack?: Layer[] };
}

/** Prefijo de montaje de un router a partir de su expresión regular (Express 4 no guarda la cadena). */
function mountPath(layer: Layer): string {
  const src = layer.regexp?.source ?? '';
  if (src === '^\\/?(?=\\/|$)' || src === '^\\/?$') return '';
  return src.replace(/^\^/, '').replace(/\\\/\?\(\?=\\\/\|\$\)$/, '').replace(/\\\//g, '/').replace(/\$$/, '');
}

function listRoutes(stack: Layer[], prefix = ''): RouteInfo[] {
  const out: RouteInfo[] = [];
  for (const layer of stack) {
    if (layer.route) {
      for (const method of Object.keys(layer.route.methods)) out.push({ method, path: prefix + layer.route.path });
    } else if (layer.name === 'router' && layer.handle?.stack) {
      out.push(...listRoutes(layer.handle.stack, prefix + mountPath(layer)));
    }
  }
  return out;
}

const MARK = 'FUGA-B-7f3a';

describe('T-02.3c · ninguna ruta devuelve ni cambia datos de otro departamento', () => {
  let a: Awaited<ReturnType<typeof makeTenant>>;
  let b: Awaited<ReturnType<typeof makeTenant>>;
  let tokenA: string;
  let apiKeyA: string;
  const idsB: Record<'document' | 'template' | 'user' | 'webhook' | 'deviceMapping', string> = {
    document: '', template: '', user: '', webhook: '', deviceMapping: '',
  };
  const routes = listRoutes((app as Express & { _router: { stack: Layer[] } })._router.stack)
    .filter(r => r.path.startsWith('/api/'));

  /** Huella de todas las filas de B en las tablas con departamento (más las reglas de sus plantillas). */
  async function fingerprintB(): Promise<string> {
    const where = { tenantId: b.tenant.id };
    const rows = await Promise.all([
      prisma.tenant.findUnique({ where: { id: b.tenant.id } }),
      prisma.document.findMany({ where }), prisma.template.findMany({ where, include: { rules: true } }),
      prisma.user.findMany({ where }), prisma.setting.findMany({ where }), prisma.auditLog.findMany({ where }),
      prisma.deviceMapping.findMany({ where }), prisma.webhook.findMany({ where }), prisma.apiKey.findMany({ where }),
      prisma.device.findMany({ where }), prisma.signatureSlot.findMany({ where }), prisma.biometricKey.findMany({ where }),
    ]);
    return JSON.stringify(rows);
  }

  /** Identificador de B que corresponde a un parámetro de la ruta. */
  function paramFor(path: string, name: string): string {
    if (/template/i.test(path) || /template/i.test(name)) return idsB.template;
    if (/webhook/i.test(path)) return idsB.webhook;
    if (/mapping/i.test(path)) return idsB.deviceMapping;
    if (/\/users|global-users/.test(path)) return idsB.user;
    return idsB.document;
  }

  const concrete = (path: string) => path.replace(/:(\w+)\??/g, (_m, name: string) => paramFor(path, name));
  const bodyText = (res: { text?: string; body?: unknown }) =>
    res.text ?? (Buffer.isBuffer(res.body) ? res.body.toString('latin1') : JSON.stringify(res.body ?? ''));

  beforeAll(async () => {
    a = await makeTenant();
    b = await makeTenant();
    const itA = await makeUser(a.tenant.id, 'IT', { operatorId: 'A-IT-FUGA', pin: '1357' });
    tokenA = await sessionFor(a.tenant, a.password, itA.user.operatorId, itA.pin);
    apiKeyA = (await runAsTenant(a.tenant.id, () =>
      createApiKey(a.tenant.id, 'A-IT-FUGA', 'HIS de A', ['documents:create', 'documents:read', 'webhooks:manage']))).key;

    // Datos de B, cada uno con una marca que no puede aparecer en ninguna respuesta a A
    const userB = await makeUser(b.tenant.id, 'nurse', { operatorId: `${MARK}-op`, pin: '2468' });
    idsB.user = userB.user.id;
    const template = await prisma.template.create({
      data: { tenantId: b.tenant.id, name: `${MARK}-plantilla`, schemaJson: [], rules: { create: { keyword: `${MARK}-regla` } } },
    });
    idsB.template = template.id;
    const doc = await prisma.document.create({
      data: {
        tenantId: b.tenant.id, originPc: `${MARK}-pc`, filename: `${MARK}-paciente.pdf`, templateId: template.id,
        extractedMetadata: jsonOf({ NHC: '99887766', DNI: '11223344B', NOMBRE: MARK }), externalId: `${MARK}-ext`,
      },
    });
    idsB.document = doc.id;
    await prisma.setting.create({ data: { tenantId: b.tenant.id, key: 'marca_fuga', value: MARK } });
    idsB.deviceMapping = (await prisma.deviceMapping.create({
      data: { tenantId: b.tenant.id, originPc: `${MARK}-pc`, kioskGroup: `${MARK}-grupo` },
    })).id;
    idsB.webhook = (await prisma.webhook.create({
      data: { tenantId: b.tenant.id, url: `https://${MARK.toLowerCase()}.hospital.local/hook`, events: 'document.signed', secretEnc: 'x', createdBy: 'B' },
    })).id;
  });

  it('el recorrido del router encuentra las rutas de la API (incluidas /api/v1 y SuperAdmin)', () => {
    expect(routes.length).toBeGreaterThan(50);
    expect(routes.some(r => r.path.startsWith('/api/v1/'))).toBe(true);
    expect(routes.some(r => r.path.startsWith('/api/documents'))).toBe(true);
    expect(routes.some(r => r.path.startsWith('/api/superadmin'))).toBe(true);
  });

  // ADR-0018: la administración de A la hace el SuperAdmin (los «IT» de las pruebas). Sus rutas globales (panel, alta y
  // baja de departamentos, usuarios de todos los departamentos) ven B por diseño y no entran en el barrido del departamento.
  const GLOBAL_BY_DESIGN = /^\/api\/(superadmin|tenants|global-users)(\/|$)/;

  it('administrando A (sesión de SuperAdmin con el departamento A), ninguna ruta del departamento devuelve datos de B ni cambia sus filas', async () => {
    const before = await fingerprintB();
    const leaks: string[] = [];
    let checked = 0;
    let authenticated = 0;
    const call = (r: RouteInfo, path: string) => {
      const req = (api() as unknown as Record<string, (p: string) => ReturnType<ReturnType<typeof api>['get']>>)[r.method](path)
        .set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${tokenA}`).set('X-Device-Token', deviceTokenOf(tokenA));
      return r.method === 'get' || r.method === 'delete' ? req : req.send({});
    };
    for (const r of routes) {
      if (GLOBAL_BY_DESIGN.test(r.path)) continue;
      const path = concrete(r.path);
      let res = await call(r, path);
      // El propio barrido cierra la sesión (logout, cambio de PIN...): se vuelve a entrar y se repite
      if (res.status === 401) {
        tokenA = await sessionFor(a.tenant, a.password, 'A-IT-FUGA', '1357');
        res = await call(r, path);
      }
      if (bodyText(res).includes(MARK)) leaks.push(`${r.method.toUpperCase()} ${r.path} → ${res.status}`);
      // SuperAdmin y la API v1 rechazan por diseño una sesión de profesional: no cuentan para el umbral
      if (!/^\/api\/(superadmin|v1)\//.test(r.path)) {
        checked++;
        if (res.status !== 401) authenticated++;
      }
    }
    expect(leaks).toEqual([]);
    expect(await fingerprintB()).toBe(before);
    // El barrido solo prueba algo si la sesión de A es válida en casi todas las rutas
    expect(authenticated).toBeGreaterThan(checked * 0.9);
  }, 240_000);

  it('con una clave de la API v1 de A, tampoco', async () => {
    const before = await fingerprintB();
    const leaks: string[] = [];
    for (const r of routes.filter(x => x.path.startsWith('/api/v1/'))) {
      const path = concrete(r.path);
      const req = (api() as unknown as Record<string, (p: string) => ReturnType<ReturnType<typeof api>['get']>>)[r.method](path)
        .set('Authorization', `Bearer ${apiKeyA}`);
      const res = r.method === 'get' || r.method === 'delete' ? await req : await req.send({});
      if (bodyText(res).includes(MARK)) leaks.push(`${r.method.toUpperCase()} ${r.path} → ${res.status}`);
    }
    expect(leaks).toEqual([]);
    expect(await fingerprintB()).toBe(before);
  }, 120_000);

  it('control: con los identificadores de A, las mismas rutas sí devuelven sus datos (el barrido detectaría una fuga)', async () => {
    const own = await prisma.document.create({ data: { tenantId: a.tenant.id, originPc: 'PC', filename: `${MARK}-propio.pdf` } });
    const res = await api().get('/api/documents').set('X-Tenant-Id', a.tenant.id).set('Authorization', `Bearer ${tokenA}`).set('X-Device-Token', deviceTokenOf(tokenA));
    expect(res.status).toBe(200);
    expect(bodyText(res)).toContain(MARK);
    const v1 = await api().get(`/api/v1/documents/${own.id}`).set('Authorization', `Bearer ${apiKeyA}`);
    expect(v1.status).toBe(200);
    await prisma.document.delete({ where: { id: own.id } });
  });
});
