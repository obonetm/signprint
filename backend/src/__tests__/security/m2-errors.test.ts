import '../test-db';
import express from 'express';
import request, { type Test } from 'supertest';
import { MulterError } from 'multer';
import { z } from 'zod';
import fs from 'fs';
import path from 'path';
import { removeTestDb } from '../test-db';
import { api, makeTenant, makeUser, MINIMAL_PDF, prisma, sessionFor, logged } from '../helpers';
import appPrisma from '../../lib/prisma';
import { AppError, GENERIC_ERROR, errorHandler, mapError, requestIdMiddleware } from '../../errors';
import { logger } from '../../lib/logger';

afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

// Cadenas que NUNCA deben llegar a un cliente
const LEAKS = /prisma|invocation|relation|does not exist|42P01|57P01|P10\d\d|\/srv\/|\/var\/|\/etc\/|node_modules|at .+\(.+:\d+:\d+\)|Traceback|ECONNREFUSED|<html|<!DOCTYPE|Unknown argument|stack/i;

/** Regresión de M2 / PoC P14 y P16: errores internos expuestos. */
describe('M2 · mapError (política de qué mensajes salen)', () => {
  it('AppError: su mensaje y estado, tal cual', () => {
    expect(mapError(new AppError('No permitido', 403, 'X'))).toMatchObject({ status: 403, body: { error: 'No permitido', code: 'X' } });
  });

  it('un Error cualquiera es 500 genérico: el mensaje interno no sale', () => {
    const { status, body, unexpected } = mapError(new Error('ENOENT: no such file /srv/app/uploads/secreto.pdf'));
    expect(status).toBe(500);
    expect(body.error).toBe(GENERIC_ERROR);
    expect(unexpected).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(LEAKS);
  });

  it('usa el mensaje de contexto del controlador (texto propio) en lugar del interno', () => {
    expect(mapError(new Error('boom interno'), 'Error al imprimir el documento.').body.error).toBe('Error al imprimir el documento.');
  });

  it.each([null, undefined, 'cadena', 42, { message: 'x /etc/passwd' }])('valores lanzados que no son Error (%p) → 500 genérico', (thrown) => {
    expect(mapError(thrown).body.error).toBe(GENERIC_ERROR);
  });

  it('errores de servicio con statusCode: 4xx/502/503/504 conservan su mensaje (escrito para el usuario); 500 no', () => {
    const svc = (statusCode: number) => Object.assign(new Error('mensaje del servicio'), { statusCode });
    for (const s of [400, 404, 409, 422, 502, 503, 504]) expect(mapError(svc(s))).toMatchObject({ status: s, body: { error: 'mensaje del servicio' } });
    expect(mapError(svc(500)).body.error).toBe(GENERIC_ERROR);
  });

  describe('Prisma', () => {
    const known = (code: string) => Object.assign(new Error('Invalid `prisma.user.update()` invocation: ... model User ...'), { name: 'PrismaClientKnownRequestError', code });

    it.each([['P2002', 409], ['P2025', 404], ['P2003', 409]])('%s → %i con mensaje propio', (code, status) => {
      const m = mapError(known(code));
      expect(m.status).toBe(status);
      expect(JSON.stringify(m.body)).not.toMatch(LEAKS);
    });

    it('código desconocido → 500 genérico y se registra', () => {
      const m = mapError(known('P9999'));
      expect(m).toMatchObject({ status: 500, unexpected: true });
      expect(m.body.error).toBe(GENERIC_ERROR);
    });

    it('PoC P16: un error de validación real de Prisma no revela consulta, modelo ni argumentos', async () => {
      const t = await makeTenant();
      const u = await makeUser(t.tenant.id, 'nurse');
      let caught: unknown;
      try { await prisma.user.update({ where: { id: u.user.id }, data: { name: { a: 1 } as unknown as string } }); } catch (e) { caught = e; }
      expect((caught as Error).message).toMatch(/Unknown argument|Invalid/);     // el error original SÍ contiene detalles
      const m = mapError(caught);
      expect(m.status).toBe(400);
      expect(m.body.error).toBe('Datos no válidos.');
      expect(JSON.stringify(m.body)).not.toMatch(LEAKS);
    });
  });

  it('Zod: 400 con campo y mensaje, sin traza', () => {
    const parsed = z.object({ originPc: z.string().min(1) }).safeParse({});
    const m = mapError(parsed.success ? undefined : parsed.error);
    expect(m.status).toBe(400);
    expect(m.body.details).toEqual([expect.objectContaining({ campo: 'originPc' })]);
    expect(JSON.stringify(m.body)).not.toMatch(/stack|at .+:\d+/);
  });

  it('Multer: tamaño → 413; otros → 400', () => {
    expect(mapError(new MulterError('LIMIT_FILE_SIZE')).status).toBe(413);
    expect(mapError(new MulterError('LIMIT_UNEXPECTED_FILE')).status).toBe(400);
  });

  it('body-parser: JSON mal formado → 400, demasiado grande → 413', () => {
    expect(mapError(Object.assign(new SyntaxError('Unexpected token } in JSON at position 5'), { type: 'entity.parse.failed', status: 400 }))).toMatchObject({ status: 400, body: { error: 'El cuerpo de la petición no es JSON válido.' } });
    expect(mapError(Object.assign(new Error('request entity too large'), { type: 'entity.too.large', status: 413 })).status).toBe(413);
  });

  it('URL con codificación inválida → 400 sin repetir la entrada', () => {
    const m = mapError(Object.assign(new URIError("Failed to decode param '%E0%A4%A'"), { status: 400, statusCode: 400 }));
    expect(m).toMatchObject({ status: 400, body: { error: 'URL no válida.' } });
  });
});

describe('M2 · manejador global (aplicación mínima)', () => {
  const build = () => {
    const app = express();
    app.use(requestIdMiddleware);
    app.get('/sync', () => { throw new Error('42P01: relation "User" does not exist at /srv/app/src/x.ts:10:5'); });
    // Express 4 no captura promesas rechazadas: los controladores usan try/catch y delegan en sendError/next
    app.get('/async', (_req, _res, next) => { Promise.reject(Object.assign(new Error('P2002 en prisma.user.create()'), { name: 'PrismaClientKnownRequestError', code: 'P2002' })).catch(next); });
    app.get('/app', () => { throw new AppError('Prohibido', 403, 'NOPE'); });
    app.use(errorHandler);
    return app;
  };
  let errSpy: jest.SpyInstance;
  beforeEach(() => { errSpy = jest.spyOn(logger, 'error').mockImplementation(() => {}); });
  afterEach(() => errSpy.mockRestore());

  it('500 inesperado: genérico + referencia; el detalle real queda en el log con la MISMA referencia', async () => {
    const res = await request(build()).get('/sync');
    expect(res.status).toBe(500);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.body.error).toBe(GENERIC_ERROR);
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
    expect(JSON.stringify(res.body)).not.toMatch(LEAKS);

    const text = logged(errSpy);
    expect(text).toContain(res.body.requestId);
    expect(text).toContain('42P01: relation');
  });

  it('un error asíncrono de Prisma se traduce a 409 con mensaje propio', async () => {
    const res = await request(build()).get('/async');
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).not.toMatch(LEAKS);
  });

  it('AppError conserva estado, mensaje y código', async () => {
    const res = await request(build()).get('/app');
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Prohibido', code: 'NOPE' });
  });

  it('cada petición recibe una referencia distinta', async () => {
    const [a, b] = await Promise.all([request(build()).get('/app'), request(build()).get('/app')]);
    expect(a.headers['x-request-id']).not.toBe(b.headers['x-request-id']);
  });
});

describe('M2 · aplicación real', () => {
  let t: Awaited<ReturnType<typeof makeTenant>>;
  let itToken: string;
  let errSpy: jest.SpyInstance;
  const dirs: string[] = [];
  const auth = (r: Test) => r.set('X-Tenant-Id', t.tenant.id).set('Authorization', `Bearer ${itToken}`);

  beforeAll(async () => {
    t = await makeTenant();
    await makeUser(t.tenant.id, 'IT', { operatorId: 'IT1', pin: '1111' });
    itToken = await sessionFor(t.tenant, t.password, 'IT1', '1111');
    dirs.push(path.join(process.cwd(), 'uploads', t.tenant.id));
  });
  beforeEach(() => { errSpy = jest.spyOn(logger, 'error').mockImplementation(() => {}); });
  afterEach(() => { errSpy.mockRestore(); jest.restoreAllMocks(); });
  afterAll(() => dirs.forEach(d => fs.rmSync(d, { recursive: true, force: true })));

  it('P14: un origen no autorizado recibe 403 en JSON (antes 500 con una página HTML)', async () => {
    const res = await api().get('/api/tenants/public').set('Origin', 'http://evil.example');
    expect(res.status).toBe(403);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.body).toMatchObject({ error: 'Origen no autorizado.', code: 'CORS_FORBIDDEN' });
    expect(res.text).not.toMatch(LEAKS);
  });

  it('P16: PUT /api/users/:id con un valor mal formado ya no devuelve el error de Prisma', async () => {
    const target = await makeUser(t.tenant.id, 'nurse');
    const res = await auth(api().put(`/api/users/${target.user.id}`)).send({ name: { a: 1 } });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Datos no válidos.');
    expect(res.text).not.toMatch(LEAKS);
  });

  it('un fallo inesperado de base de datos es 500 genérico con referencia (sin SQL ni rutas)', async () => {
    jest.spyOn(appPrisma.user, 'findMany').mockRejectedValue(new Error('42P01: relation "User" does not exist (postgresql://db:5432/clinicsign)'));
    const res = await auth(api().get('/api/users'));
    expect(res.status).toBe(500);
    expect(res.text).not.toMatch(LEAKS);
    expect(res.body.requestId).toMatch(/^[0-9a-f]{8}$/);
  });

  it('el health público no devuelve el texto del error', async () => {
    jest.spyOn(appPrisma, '$queryRaw').mockRejectedValue(new Error("P1001: Can't reach database server at `db:5432`"));
    const res = await api().get('/api/health');
    expect(res.status).toBe(503);                                 // B1: sin BD → 503 (el healthcheck lo detecta)
    expect(res.body).toEqual({ status: 'degraded' });
    expect(res.text).not.toMatch(LEAKS);
  });

  it('JSON mal formado → 400 JSON; cuerpo enorme → 413 JSON', async () => {
    const bad = await api().post('/api/tenants/login').set('Content-Type', 'application/json').send('{"slug": ');
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('El cuerpo de la petición no es JSON válido.');
    expect(bad.text).not.toMatch(LEAKS);

    const big = await api().post('/api/tenants/login').set('Content-Type', 'application/json').send(JSON.stringify({ slug: 'x'.repeat(11 * 1024 * 1024) }));
    expect(big.status).toBe(413);
    expect(big.text).not.toMatch(LEAKS);
  });

  it('rutas /api inexistentes → 404 JSON (antes HTML "Cannot GET")', async () => {
    const res = await auth(api().get('/api/no-existe'));
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Recurso no encontrado.' });
  });

  it('URL con codificación inválida → 400 JSON', async () => {
    const res = await auth(api().get('/api/documents/%E0%A4%A'));
    expect(res.status).toBe(400);
    expect(res.text).not.toMatch(LEAKS);
  });

  it('subida de un archivo que no es PDF → 415 JSON (antes 500)', async () => {
    const res = await auth(api().post('/api/documents/upload')).field('filename', 'a.txt').field('originPc', 'PC')
      .attach('pdf', Buffer.from('texto'), { filename: 'a.txt', contentType: 'text/plain' });
    expect(res.status).toBe(415);
    expect(res.body.error).toMatch(/PDF/);
  });

  it('un PDF falso (tipo correcto, contenido no) → 415 con código; datos de subida inválidos → 400 con campos', async () => {
    const fake = await auth(api().post('/api/documents/upload')).field('filename', 'a.pdf').field('originPc', 'PC')
      .attach('pdf', Buffer.from('no soy un pdf'), { filename: 'a.pdf', contentType: 'application/pdf' });
    expect(fake.status).toBe(415);
    expect(fake.body.code).toBe('INVALID_PDF_FORMAT');

    const invalid = await auth(api().post('/api/documents/upload')).field('filename', 'a.pdf')
      .attach('pdf', MINIMAL_PDF, { filename: 'a.pdf', contentType: 'application/pdf' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toBe('Parámetros inválidos.');
    expect(invalid.body.details).toEqual([expect.objectContaining({ campo: 'originPc' })]);
    expect(invalid.text).not.toMatch(LEAKS);
  });

  it('los errores de negocio siguen llegando con su mensaje y estado (409 duplicado, 400 categoría, 404)', async () => {
    await makeUser(t.tenant.id, 'nurse', { operatorId: 'ENF-DUP' });
    const dup = await auth(api().post('/api/users')).send({ operatorId: 'ENF-DUP', name: 'x', category: 'nurse', pin: '1234' });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatch(/Ya existe un profesional/);

    const role = await auth(api().post('/api/users')).send({ operatorId: 'NUEVO', name: 'x', category: 'superheroe', pin: '1234' });
    expect(role.status).toBe(400);
    expect(role.body.error).toMatch(/Categoría inválida/);

    const missing = await auth(api().put('/api/users/id-que-no-existe')).send({ name: 'x' });
    expect(missing.status).toBe(404);
  });
});
